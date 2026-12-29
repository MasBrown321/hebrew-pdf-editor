# Hebrew PDF editor

Edit text in Hebrew and mixed Hebrew-English PDFs in the browser without scrambling the text.
PDF files are opened, edited and saved on your device. Nothing is uploaded.

## Run it

It is a static site with no build step. Serve this folder with any web server:

    python3 -m http.server

## Files

- `index.html`: the interface
- `engine.js`: rebuilds typing order from glyph positions and writes edits back
- `vendor/`: MuPDF.js 1.28.6 and bidi-js
- `fonts/`: Hebrew and Latin subsets of Arimo, David Libre, Tinos, Frank Ruhl Libre and Heebo, merged and renamed

## Known limits

- Edits one line at a time, with no paragraph reflow
- Scanned pages and sideways text cannot be edited, but text can be added on top
- Vowelled text (niqqud) from some PDFs can lose spaces or marks

## License

AGPL-3.0, as required by [MuPDF.js](https://github.com/ArtifexSoftware/mupdf.js). Fonts are under the SIL Open Font License. See `licenses/`.
