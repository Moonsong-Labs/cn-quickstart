# Canton Network Quickstart Frontend

The page that sells the license. It gets the offer from the [backend](../backend-ts/README.md) and the payment data from the public token registry. It does the rest through the user's wallet, which must implement [CIP-0103](https://github.com/canton-foundation/cips/blob/main/cip-0103/cip-0103.md). The wallet reads the user's contracts, asks the user to approve each payment, and submits it to the user's node.

The user's node must have the `quickstart-licensing` package.

## Development Server Setup

1. From this directory, run:

    ```sh
    pnpm -w qs dev frontend --start
    ```
   
    This is the equivalent of `pnpm qs start`, but with a vite live reload server.
    
    2. In this directory, start the frontend development server, which will reverse proxy requests to the backend.
    
    ```sh
    pnpm run dev
    ```

    The development server will proxy requests to the backend, which is configured through docker-compose.

## Built with React, TypeScript, and Vite

This project uses Vite with React and TypeScript. To learn more about Vite with React, visit the [Vite](https://vitejs.dev/guide/).
