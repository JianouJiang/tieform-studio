# Tieform

[Open the public design studio](https://jianoujiang.github.io/tieform-studio/)

Paste a screenshot, drop a photo, or open a sample fabric. Tieform finds the tie, estimates its repeating pattern, and applies it to a complete necktie. You can move or resize the fabric selection, zoom into the reference, and adjust the motif scale, angle and blade width.

## Trying a screenshot

1. Copy the image itself and press **Ctrl+V** or **⌘V** anywhere in the studio. **Upload a photo** also accepts JPG, PNG and WebP.
2. Check the selection. A flat section of the blade with two or more visible repeats gives the algorithm more information. Drag a new rectangle for difficult shots. On a keyboard, focus the photo and use the arrow keys to move the box or + and − to resize it.
3. Inspect the **Fabric**, **Knotted** and **Full length** views. **Compare** shows the selected photo pixels and the reconstruction at the same magnification. Use **Preserve motifs** for crests or accents and **Tile my selection** when you want a specific complete region repeated.
4. **Download maker files** produces a ZIP with an SVG at finished face dimensions, a transparent 300 ppi full-length PNG proof, a PNG repeat cell, physical placement vectors and notes for a maker.

The studio shows how many original pixels are in the selected fabric. Two or more visible copies can improve a small motif. An isolated crest can preserve its visible colours and silhouette even when its exact spacing must be estimated. Fine lettering or a symbol already lost to blur may need a closer reference. The studio estimates physical scale from the photograph. Cropping, perspective, blur, screen colour and fabric folds affect the match. The maker uses their own cutting pattern, bleed, lining and finishing details, then confirms the design on a physical proof.

## How it works

The first personal photo loads a bundled MediaPipe EfficientDet-Lite0 model in the browser. It detects neckties and proposes a patch inside the visible blade. Manual selection works even when the model cannot locate the tie. The pattern estimator reads the chosen area from the original upload. It pools stripe colours at fractional-pixel offsets and checks for residual two-dimensional motifs before simplifying a design to stripes. For dots, diamonds and mixed prints it registers repeated cells and back-projects measured pixel errors into a shared tile. Sparse badges can use the visible neighbours to estimate spacing. A 300 ppi PNG writer renders the tie in short bands to support mobile canvas limits. Samples use predefined fabric areas and the same reconstruction code as uploads.

The public GitHub Pages build serves the files in `docs/`. Photos, reconstruction and ZIP exports stay on the device. An uploaded photo is never committed, saved to a server or sent to an AI provider. The public build has no checkout endpoint.

## Run locally

For the browser studio alone, run `python3 -m http.server 4173 --directory docs` from the repository and open `http://localhost:4173`. All model files, fonts and application dependencies used by the public studio are served from the site itself.

The optional Node service requires Node 22.13 or newer. Run `npm ci`, then `npm start`. By default it serves the studio at `http://127.0.0.1:4173` with ordering offline. Run `npm test` for the order and artwork regression tests.

With Python Playwright and Chromium installed, run `python3 tests/browser.py http://127.0.0.1:4173/` against a running studio to verify the calibrated repeats, low-resolution motifs, physical PNG density and the mobile comparison view.

## Paid orders and manufacturing

Deploy the included Node service on an HTTPS commerce host with a persistent local disk before enabling payments. GitHub Pages hosts the design prototype. [GitHub Pages usage limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)

Set these server-side environment variables on the commerce host:

| Setting | Purpose |
| --- | --- |
| `PUBLIC_ORIGIN` | The exact HTTPS origin serving both the studio and the API. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe merchant credentials and the signing secret for this webhook. |
| `STRIPE_PRICE_ID` | An active, one-time price for one custom tie. The studio reads the currency and price from Stripe. |
| `SHIPPING_COUNTRIES` | Comma-separated delivery countries using two-letter country codes. |
| `STRIPE_SHIPPING_RATE_ID` | Optional Stripe shipping rate when delivery is charged separately. |
| `MAKER_URL`, `MAKER_TOKEN` | The contracted maker’s HTTPS order endpoint and bearer credential. |
| `ORDER_DATA_DIR` | Directory on a persistent disk for the SQLite order queue. Defaults to `orders/data/`. |
| `HOST`, `PORT` | Listening address and port. Use the address required by the host. |

Register `POST /api/stripe/webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `checkout.session.expired`. Start with Stripe test keys and a test maker endpoint. On a configured host, the buyer reviews the actual price, approves the artwork, and enters shipping and card details at Stripe Checkout. The server verifies the webhook signature, retrieves the paid session, and checks the stored order and price before queuing production. [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment)

The maker endpoint receives a JSON body with `orderId`, `quantity`, `shipping`, `spec`, `fullTieSvg`, `repeatTilePng` and `notes`. The SVG embeds the approved repeat image. The reference photograph is never part of the order. The maker must persist the supplied `Idempotency-Key` and return HTTP 2xx only after accepting the order. The queue retries transient delivery failures under the same key and removes delivery details and artwork from its database after acceptance. A merchant must agree the artwork specification, proofs, delivery terms and price with their chosen manufacturer before taking real orders.

## Assets

The hero photograph and the three repeat-calibrated example swatches were created for this studio. Model, runtime, font and ZIP-library sources are documented in [third-party notices](THIRD_PARTY.md).
