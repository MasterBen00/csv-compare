# CSV Compare

[CSV Compare](https://csv-compare.baniamin.com/) compares CSV and Excel (`.xlsx`) files on your device. Pick a worksheet for each Excel file and one or more shared columns that uniquely identify each row. Review the differences and download the full report as CSV.

- Run `npm ci` to install the pinned dependencies.
- Run `npm test` to test parsing, row matching, and export.
- Run `npx wrangler dev` to open a local preview.
- Use **Try sample files** to see a comparison without choosing your own files.
- Use **Try matching two columns** to match order lines by Order ID and Line ID together.

## Comparison settings

Cells are compared exactly by default. Open **Comparison settings** to ignore letter case, ignore leading, trailing, and repeated spaces, or treat plain numbers within a set distance as equal. Match columns are always compared exactly. Results name the settings used, and the table and download keep the original values.

## File sizes

CSV input is streamed in a background worker, and the row index and results are kept in temporary browser storage. Capacity depends on your browser's available storage. CSV input must be UTF-8 with a header and no more than 1,024 columns.

Excel uses the worksheet's displayed cell values, including formatted IDs. The first populated row supplies the headers. Workbooks up to 32 MiB compressed and 128 MiB expanded are supported. Save larger Excel sheets as CSV to use streaming.

## Deployment

Pushes to `master` trigger Cloudflare Workers Builds. Cloudflare runs `npm test` and then `npx wrangler deploy`. Wrangler builds the static assets, including a local copy of the Excel reader, before publishing.

## Licence

The code is open source under the [MIT licence](LICENSE).
