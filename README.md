# CSV Compare

[CSV Compare](https://csv-compare.baniamin.com/) compares two CSV exports in your browser without uploading either file. Pick a shared column with a unique value for each row, review the changes, and download the full diff.

- Run `npm test` to test parsing, row matching, and export.
- Run `npx wrangler dev` to open a local preview.
- Use **Try sample files** to see a comparison without choosing your own files.

## Deployment

Pushes to `master` trigger Cloudflare Workers Builds. Cloudflare runs `npm test` and then `npx wrangler deploy` to publish the Worker and its static assets.
