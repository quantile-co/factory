/** A tool a command needs is not on PATH or not in the project's environment. */
export class ToolNotInstalled extends Error {
  readonly command: string;

  constructor(command: string) {
    super(`${command} is not installed`);
    this.name = "ToolNotInstalled";
    this.command = command;
  }
}
