# Stock Tracker deployment

- Build the tested release for `linux/amd64` and push a versioned tag to Docker Hub under `vamsi2654/stock-tracker`.
- Update the existing Azure Container App `stock-tracker` in resource group `stock-tracker-rg` and subscription `POC` to use that exact `docker.io/vamsi2654/stock-tracker:<tag>` image. Preserve its scale settings.
- Verify the new revision and the requested changes on the live app.
- Use Docker Hub as the image registry for this app. Do not use Azure Container Registry.
