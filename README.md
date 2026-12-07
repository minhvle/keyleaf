# Keyleaf

An installable typing practice app for your own TXT, EPUB, or PDF files. It runs locally in the browser and needs no account, build step, or server-side code.

## Run locally

From this folder, run `python -m http.server 8000` (or `py -m http.server 8000` on Windows), then open `http://localhost:8000`. Use a local web server for development and HTTPS for ordinary hosting so the browser can install the app and enable offline use.

## Publish on GitHub Pages

Copy the contents of this folder into the root of a repository, including the `icons` folder. In the repository’s **Settings → Pages**, select **Deploy from a branch**, select the uploaded branch and **/ (root)**, then save. Open the Pages URL after GitHub finishes building. Relative URLs let Keyleaf work in a project subdirectory. When updating a deployed app, increment the cache version in `sw.js` so existing users receive the new files. Close other open tabs running the older version to let the update activate.

## Practise and install

- Select **Import text file** and choose a TXT file up to 2 MiB, or an EPUB or PDF file up to 25 MiB. TXT supports UTF-8 and UTF-16 with a byte-order mark. EPUB and PDF imports are limited to 2 million extracted characters.
- Use DRM-free EPUBs. Keyleaf follows their chapter reading order. Use PDFs with selectable text. Searchable scans with an OCR text layer also work. Scanned pages without a text layer are skipped, and multi-column PDF text may appear out of order. Password-protected PDFs require an unlocked copy.
- Imports are processed in the browser and are available offline after the app finishes setting up its offline cache.
- Type in the input below the passage. Mistakes are underlined. Use **Backspace** to correct them and **Enter** for a displayed ↵. Smart quotation marks and dashes also accept their straight-keyboard equivalents. Line wrapping within a paragraph, repeated horizontal whitespace, and tabs become ordinary spaces.
- Use **Previous** and **Next** to move through the text. **Restart** clears attempts and elapsed time for the current passage. Speed uses five correctly positioned characters per word, while accuracy includes mistakes you later correct. The clock starts with typing and pauses when the input loses focus.
- Select **Install app** or the browser’s installation option. After the first successful visit, the app can reopen offline. Imported texts and progress stay in this browser. Clearing site data removes them.

## Third-party software

PDF text extraction uses Mozilla PDF.js 5.6.205. Its licence is included in `vendor/PDFJS-LICENSE.txt`. The bundled PDF resource archive also contains its CMap and standard font licence files.
