# Herriman Christmas Concert program editor

A small web editor for the Herriman South Community Christmas Concert program. The conductor edits the
program in the browser, previews it, and publishes it with one button. The printed QR code opens
**ckearl.com/hc26**, which always serves the newest published PDF, so the QR code never changes.

**Editor:** https://ckearl.github.io/herriman-program/ (password protected)

## How it works

```
docs/  (GitHub Pages)                    lambda/  (AWS Lambda, Function URL)
  index.html + editor.js   ── POST ──▶     handler.mjs   load · upload · preview · publish
  print.html + render/     ◀─ same ──▶     pdf.mjs       Chromium prints docs/print.html,
  (live preview)              code                       pdf-lib merges uploaded PDFs
                                                    │
                                                    ▼
                          S3 herriman-choir-concert
                            2026-herriman-christmas.pdf     live, public  ◀── ckearl.com/hc26 (301)
                            2026-herriman-christmas-N.pdf   earlier versions, private
                            editor/program.json             the content (private)
                            editor/uploads/                 uploaded pages and sheet music (private)
```

- **One renderer.** `docs/render/program.js` and `program.css` lay out the front, back and lyrics
  pages. The editor's live preview and the published PDF both use them, so what you see is what
  gets published. Pages are 542 × 826 CSS px, printed at 406.5 × 619.5 pt. Sizes and positions
  were measured from the designer's exports.
- **Uploads.** The front or back can be replaced by an uploaded PDF, PNG or JPG. The sheet music
  is an uploaded PDF added after the lyrics, unchanged.
- **Lyrics** flow onto as many pages as needed. `{scorePage}` in a lyric becomes the page where
  the sheet music starts.
- **Publish** refuses if anything overflows its page. It saves the live PDF as the next
  `-N` archive (private), uploads the new one (public-read, no-cache), and saves `program.json`.

## Working on it

```sh
cd lambda && npm install
node cli.mjs ../data/program.json ../out/program.pdf        # build the PDF locally (uses installed Chrome)

# local editor against the real bucket. Publishing goes to editor/test/…, never the live PDF
PASSWORD_SHA256=$(printf %s local-test-password | shasum -a 256 | cut -d' ' -f1) AWS_REGION=us-west-2 \
  node ../scripts/dev-server.mjs                             # http://127.0.0.1:8787
node test-e2e.mjs                                            # drives the editor end to end

../scripts/deploy-lambda.sh                                  # deploy backend changes
../scripts/deploy-lambda.sh password                         # change the editor password
```

Changes under `docs/` go live on GitHub Pages when pushed to `main`. If you change
`docs/render/` or `docs/print.html`, also run `scripts/deploy-lambda.sh`, because the Lambda
bundles its own copy for printing.

`scripts/overlay.py` and `scripts/lines.py` compare a render against a reference export (an
overlay image and line-by-line positions). They were used to match the original design.

Fonts: Cormorant Garamond and Source Sans 3 (Adobe's official 3.052 files), both under the SIL
Open Font License. See `docs/fonts/`.
