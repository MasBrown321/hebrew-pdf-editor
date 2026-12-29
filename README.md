# Hebrew PDF editor

Edit text in Hebrew and mixed Hebrew-English PDFs in the browser without scrambling the text.
PDF files are opened, edited and saved on your device. Nothing is uploaded.

## Run it

It is a static site with no build step. Serve the `site` folder with any web server:

    python3 -m http.server -d site

## iPhone and iPad

Every push builds an unsigned IPA and publishes it under Releases. Add this source to a sideloading app that reads
AltStore-style sources, and sign the app with your own certificate or Apple ID:

    https://masbrown321.github.io/hebrew-pdf-editor/source.json

Requires iOS 16.4 or later.

## Files

- `site/index.html`: the interface
- `site/engine.js`: rebuilds typing order from glyph positions and writes edits back
- `site/vendor/`: MuPDF.js 1.28.6 and bidi-js
- `ios/`: the iPhone app, a thin wrapper around the same site
- `site/fonts/`: Hebrew and Latin subsets of Arimo, David Libre, Tinos, Frank Ruhl Libre and Heebo, merged and renamed

## Known limits

- Edits one line at a time, with no paragraph reflow
- Scanned pages and sideways text cannot be edited, but text can be added on top
- Vowelled text (niqqud) from some PDFs can lose spaces or marks

## License

AGPL-3.0, as required by [MuPDF.js](https://github.com/ArtifexSoftware/mupdf.js). Fonts are under the SIL Open Font License. See `licenses/`.
