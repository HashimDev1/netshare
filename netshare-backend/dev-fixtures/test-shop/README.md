# Test shop

A small local website for checking the e-commerce and content change monitors with changes you control.
It listens on `127.0.0.1` only and refuses to start when `NODE_ENV=production`.

1. Start the shop: `npm run fixtures:shop`
2. Start the backend with `CLOUD_FETCH_DEV_ALLOW_HOSTS=127.0.0.1:8099`. Without it, cloud checks refuse local addresses.
3. Create monitors for these pages:
   - Product pages (one product, three sellers, PKR): `/shop/audio-hub`, `/shop/gadget-lane`, `/shop/sound-store`
   - Content pages: `/pricing`, `/news`

Change the pages between checks. The body is merged into the current state; lists are replaced:

```bash
# Drop a price, then sell out
curl -X POST http://127.0.0.1:8099/admin/state -H 'Content-Type: application/json' \
  -d '{"sellers":{"audio-hub":{"price":"16650.00"}}}'
curl -X POST http://127.0.0.1:8099/admin/state -H 'Content-Type: application/json' \
  -d '{"sellers":{"gadget-lane":{"inStock":false}}}'

# Make a page fail
curl -X POST http://127.0.0.1:8099/admin/state -H 'Content-Type: application/json' \
  -d '{"failures":{"/shop/audio-hub":503}}'
```

`GET /admin/state` shows the current state. `POST /admin/reset` restores the start values.
