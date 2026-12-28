// The TraceStore on Langfuse: turns go to the factory project as OTel
// traces, and come back through the Observations API v2. A workspace secret
// proxy swaps the project key into the authorization header of requests to
// Langfuse, so this sends only the proxy's placeholder and the key never
// enters the orb.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { TraceStore } from "../services/trace-store.ts";
import type { Observation } from "../types/session.ts";
import {
  attributes,
  type Media,
  type Span,
  sessionTag,
  threadCreatedAt,
} from "../types/turn.ts";

/** The host whose requests the secret proxy authorizes. */
export const langfuseHost = "us.cloud.langfuse.com";
const api = `https://${langfuseHost}/api/public`;

type Headers = Readonly<Record<string, string>>;

export interface LangfuseOptions {
  /** The authorization header: `Bearer` and the secret proxy's placeholder. */
  readonly authorization: string;
  /**
   * Settles once requests may be sent. A request sent before the orb routes
   * Langfuse through the secret proxy carries the placeholder to Langfuse.
   */
  readonly ready?: Promise<void>;
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

/**
 * Fetches with the retries Langfuse's SDK uses: up to three more attempts
 * after a network error, a 429 or a 5xx, backing off from one second or
 * waiting as long as Retry-After asks. Other responses return at once.
 */
// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- fetch takes a mutable RequestInit.
async function retrying(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response | undefined;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (attempt >= 3 || init.signal?.aborted === true) throw error;
    }
    if (
      response !== undefined &&
      (attempt >= 3 || (response.status !== 429 && response.status < 500))
    )
      return response;
    const after = Number(response?.headers.get("retry-after"));
    await sleep(after > 0 ? after * 1000 : 1000 * 2 ** attempt);
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The Langfuse headers for the project the key belongs to. */
async function connect(authorization: string): Promise<Headers> {
  // A project key lists only its own project; later requests name it.
  const response = await retrying(`${api}/projects`, {
    headers: { authorization },
  });
  if (!response.ok)
    throw new AppError(
      "upstream",
      `Langfuse rejected the project key (HTTP ${response.status}).`,
    );
  const body: unknown = await response.json();
  const projects: readonly unknown[] =
    isRecord(body) && Array.isArray(body.data) ? body.data : [];
  const [project] = projects;
  if (!isRecord(project) || typeof project.id !== "string")
    throw new AppError("upstream", "Langfuse listed no project for the key.");
  return { authorization, "langfuse-project-id": project.id };
}

export class LangfuseTraceStore implements TraceStore {
  readonly #options: LangfuseOptions;
  #connected: Promise<Headers> | undefined;

  constructor(options: LangfuseOptions) {
    this.#options = options;
  }

  // Connect on first use and again after a failure, so a Langfuse outage at
  // startup doesn't stop recording for the life of the store.
  async #headers(): Promise<Headers> {
    await this.#options.ready;
    this.#connected ??= connect(this.#options.authorization);
    try {
      return await this.#connected;
    } catch (error) {
      this.#connected = undefined;
      throw error;
    }
  }

  async send(spans: readonly Span[]): Promise<void> {
    const response = await retrying(`${api}/otel/v1/traces`, {
      method: "POST",
      headers: {
        ...(await this.#headers()),
        "content-type": "application/json",
        // Without it Langfuse delays the trace on the v2 read path.
        "x-langfuse-ingestion-version": "4",
      },
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: { attributes: attributes({ "service.name": "amp" }) },
            scopeSpans: [
              { scope: { name: "@quantile-co/factory-amp" }, spans },
            ],
          },
        ],
      }),
    });
    if (!response.ok)
      throw new AppError(
        "upstream",
        `Langfuse rejected a turn (HTTP ${response.status}).`,
      );
  }

  /**
   * Uploads an image the way Langfuse's SDKs do: ask for a presigned URL,
   * PUT the bytes to blob storage, then report the upload's status. Langfuse
   * returns no URL for an image the project already holds.
   */
  async upload(media: Media): Promise<void> {
    const bytes = Buffer.from(media.data, "base64");
    const json = {
      ...(await this.#headers()),
      "content-type": "application/json",
    };
    const created = await retrying(`${api}/media`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        traceId: media.traceId,
        observationId: media.observationId,
        contentType: media.contentType,
        contentLength: bytes.length,
        sha256Hash: media.sha256Hash,
        field: "output",
      }),
    });
    if (!created.ok)
      throw new AppError(
        "upstream",
        `Langfuse refused an image (HTTP ${created.status}).`,
      );
    // The media upload URL response schema.
    const { mediaId, uploadUrl } = (await created.json()) as {
      readonly mediaId: string;
      readonly uploadUrl?: string | null;
    };
    if (uploadUrl == null) return;
    const start = Date.now();
    const put = await retrying(uploadUrl, {
      method: "PUT",
      headers: {
        "content-type": media.contentType,
        "x-amz-checksum-sha256": media.sha256Hash,
      },
      body: new Uint8Array(bytes),
    });
    await retrying(`${api}/media/${encodeURIComponent(mediaId)}`, {
      method: "PATCH",
      headers: json,
      body: JSON.stringify({
        uploadedAt: new Date().toISOString(),
        uploadHttpStatus: put.status,
        uploadHttpError: put.ok ? null : await put.text(),
        uploadTimeMs: Date.now() - start,
      }),
    });
    if (!put.ok)
      throw new AppError(
        "upstream",
        `An image upload failed (HTTP ${put.status}).`,
      );
  }

  /**
   * Langfuse's `matches` operator is an indexed, case-insensitive literal
   * search; Langfuse limits the window to the plan's data access.
   */
  async search(
    column: "input" | "output",
    phrase: string,
    signal?: AbortSignal,
  ): Promise<Observation[]> {
    const query = new URLSearchParams({
      fields: "core,basic,io",
      fromStartTime: new Date(Date.now() - 90 * 86_400_000).toISOString(),
      limit: "50",
      filter: JSON.stringify([
        {
          type: "boolean",
          column: "isRootObservation",
          operator: "=",
          value: true,
        },
        {
          type: "arrayOptions",
          column: "tags",
          operator: "any of",
          value: [sessionTag],
        },
        { type: "string", column, operator: "matches", value: phrase },
      ]),
    });
    const response = await retrying(`${api}/v2/observations?${query}`, {
      headers: await this.#headers(),
      signal,
    });
    if (!response.ok)
      throw new AppError(
        "upstream",
        `Langfuse returned HTTP ${response.status} searching.`,
      );
    // The Observations API v2 response schema, limited to the fields requested.
    const page = (await response.json()) as {
      readonly data: readonly Observation[];
    };
    return [...page.data];
  }

  async read(threadID: string): Promise<Observation[]> {
    const headers = await this.#headers();
    const created = threadCreatedAt(threadID) ?? Date.now() - 90 * 86_400_000;
    const rows: Observation[] = [];
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({
        sessionId: threadID,
        fields: "core,basic,io,metadata",
        fromStartTime: new Date(created - 3_600_000).toISOString(),
        toStartTime: new Date(Date.now() + 3_600_000).toISOString(),
        limit: "1000",
        ...(cursor === undefined ? {} : { cursor }),
      });
      const response = await fetch(`${api}/v2/observations?${query}`, {
        headers,
      });
      if (!response.ok)
        throw new AppError(
          "upstream",
          `Langfuse returned HTTP ${response.status} reading ${threadID}.`,
        );
      // The Observations API v2 response schema, limited to the fields requested.
      const page = (await response.json()) as {
        readonly data: readonly Observation[];
        readonly meta?: { readonly cursor?: string | null };
      };
      rows.push(...page.data);
      cursor = page.meta?.cursor ?? undefined;
    } while (cursor !== undefined);
    return rows;
  }
}
