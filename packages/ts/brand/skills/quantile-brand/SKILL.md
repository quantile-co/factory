---
name: quantile-brand
description: Generates the Quantile brand assets (icon, favicon, logos, wordmarks, social cards and X header) as SVG, PNG and ICO files. Use when asked to create, regenerate or update Quantile brand assets, logos or favicons in a repository.
---

# Quantile brand assets

`generate.ts` draws every asset from the Prompt 800 italic font and writes them into one directory. The drawing is deterministic: the same font and library versions produce byte-identical files, so generate, then commit the directory.

## Generate

- Make sure the repository has these exact development dependencies, which `generate.ts` imports:

  ```sh
  pnpm add -D @fontsource/prompt@5.3.1 fontkit@2.0.4 png-to-ico@3.0.2 sharp@0.35.6
  ```

- Run the script with Node 26 and the output directory, relative to the current directory:

  ```sh
  node <skill-directory>/generate.ts <output-directory>
  ```

  It prints `Generated 16 brand assets.` and overwrites files of the same name.

- Read the two `*.alt.txt` files it writes and use them as the alt text for the matching social card.

## Files

- `icon.svg`, `favicon.ico`, `apple-icon.png`: the square mark for apps and browsers.
- `logo-{dark,light}.svg` and `-1024.png`: mark plus wordmark on a dark or light background.
- `wordmark-{dark,light}.svg` and `-1600.png`: the name alone.
- `social-1200x630.png`, `brand-social-1200x630.png`: Open Graph cards.
- `x-header-1500x500.png`: the X profile header.

Change the drawing only in `generate.ts`; never edit a generated file by hand.
