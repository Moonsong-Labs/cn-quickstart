# Canton Network Quickstart Frontend

This frontend enables interaction with the backend components of the Canton Network Quickstart.

## Development Server Setup

1. In the parent directory, run.

    ```sh
    make start-vite-dev
    ```
   
    This is the equivalent of `make start`, but with a vite live reload server.
    
    2. In this directory, start the frontend development server, which will reverse proxy requests to the backend.
    
    ```sh
    pnpm run dev
    ```

    The development server will proxy requests to the backend, which is configured through docker-compose.

## Offer page

`offer.html` sells and renews licenses without the backend. It needs only static files, a wallet that implements [CIP-0103](https://github.com/canton-foundation/cips/blob/main/cip-0103/cip-0103.md), and the public token registry. The wallet gives the page access to the user's node.

1. Make sure that the provider's node and the user's node have the `quickstart-licensing` package.
2. Create the offer as the provider. The script writes `public/offer.json`. The comment at the top of the script lists the settings for a network other than LocalNet.

    ```sh
    node scripts/publish-offer.ts --plan basic --fee 100 --days 30
    ```

3. Build the frontend and serve `dist` with any static file server. The page is at `/offer.html`.

    ```sh
    pnpm run build
    ```

Run the script again when you change the price, or when the page says that the offer is out of date.

A new offer does not replace the old one. Users can still buy at the old price until the provider archives the old `LicenseOffer` contract.

## Built with React, TypeScript, and Vite

This project uses Vite with React and TypeScript. To learn more about Vite with React, visit the [Vite](https://vitejs.dev/guide/).
