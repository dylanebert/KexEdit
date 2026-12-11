import { lstat, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { openSavedRide } from "./document";
import { savedRidePage, savedRideRoute } from "./saved-ride-route";

/** Serve the built editor and reread the same saved ride on each page load. */
export async function serveSavedRide(file: string, noOpen: boolean): Promise<string> {
    const ride = resolve(file);
    openSavedRide(await readFile(ride, "utf8"));
    const server = await preview({
        configFile: false,
        logLevel: "silent",
        preview: { host: "127.0.0.1", port: 0, strictPort: true, open: noOpen ? false : savedRidePage, cors: false },
        plugins: [{
            name: "kexedit-open",
            async configurePreviewServer(server) {
                const dist = resolve(server.config.root, server.config.environments.client.build.outDir);
                if (!await lstat(dist).then(file => file.isDirectory(), () => false) ||
                    !await lstat(resolve(dist, "index.html")).then(file => file.isFile(), () => false)) {
                    throw new Error("open requires an existing build (bun run build)");
                }
                if ((await readdir(dist, { recursive: true, withFileTypes: true })).some(entry => entry.isSymbolicLink())) {
                    throw new Error("open preview build must not contain symlinks");
                }
                server.middlewares.use((req, res, next) => {
                    const authority = `127.0.0.1:${req.socket.localPort}`;
                    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== `http://${authority}`)) {
                        res.writeHead(403).end();
                        return;
                    }
                    if (req.method !== "GET") {
                        res.writeHead(405).end();
                        return;
                    }
                    if (req.url === savedRideRoute) {
                        void readFile(ride).then(
                            text => res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(text),
                            () => res.writeHead(404, { "Cache-Control": "no-store" }).end(),
                        );
                        return;
                    }
                    // Expose the editor's built entry and bundles, not a directory of saved rides.
                    if (req.url === savedRidePage || req.url === "/" || /^\/assets\/[\w.-]+\.(?:js|css)$/.test(req.url ?? "")) next();
                    else res.writeHead(404).end();
                });
            },
        }],
    });
    const address = server.httpServer.address();
    if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
        await server.close();
        throw new Error("open preview did not bind to 127.0.0.1");
    }
    return `http://127.0.0.1:${address.port}${savedRidePage}`;
}
