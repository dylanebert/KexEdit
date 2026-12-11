import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { hostViewParam, hostViewRide } from "./host-view-route";

/** Serve the built editor and a read-only snapshot of the host's committed document. */
export async function serveHostView(readRide: () => Promise<string>, noOpen: boolean) {
    const handle = randomBytes(32).toString("base64url");
    const page = `/?${hostViewParam}=${handle}`;
    const matches = (value: string | undefined, expected: string) => {
        const bytes = Buffer.from(value ?? "");
        return bytes.length === expected.length && timingSafeEqual(bytes, Buffer.from(expected));
    };
    const server = await preview({
        configFile: false,
        logLevel: "silent",
        preview: { host: "127.0.0.1", port: 0, strictPort: true, open: false, cors: false },
        plugins: [{
            name: "kexedit-host-view",
            async configurePreviewServer(server) {
                const dist = resolve(server.config.root, server.config.environments.client.build.outDir);
                if (!await lstat(dist).then(file => file.isDirectory(), () => false) ||
                    !await lstat(resolve(dist, "index.html")).then(file => file.isFile(), () => false)) {
                    throw new Error("host --view requires an existing build (bun run build)");
                }
                if ((await readdir(dist, { recursive: true, withFileTypes: true })).some(entry => entry.isSymbolicLink())) {
                    throw new Error("host view build must not contain symlinks");
                }
                server.middlewares.use((req, res, next) => {
                    const authority = `127.0.0.1:${req.socket.localPort}`;
                    res.setHeader("Referrer-Policy", "no-referrer");
                    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== `http://${authority}`)) {
                        res.writeHead(403).end();
                        return;
                    }
                    if (req.method !== "GET") {
                        res.writeHead(405).end();
                        return;
                    }
                    if (req.url === hostViewRide) {
                        res.setHeader("Cache-Control", "no-store");
                        if (!matches(req.headers.authorization, `Bearer ${handle}`)) {
                            res.writeHead(403).end();
                            return;
                        }
                        void readRide().then(
                            text => res.writeHead(200, { "Content-Type": "application/json" }).end(text),
                            () => res.writeHead(500).end(),
                        );
                    } else if (/^\/assets\/[\w.-]+\.(?:js|css)$/.test(req.url ?? "")) {
                        next();
                    } else if (matches(req.url, page)) {
                        res.setHeader("Cache-Control", "no-store");
                        req.url = "/";
                        next();
                    } else {
                        res.writeHead(403).end();
                    }
                });
            },
        }],
    });
    const address = server.httpServer.address();
    if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
        await server.close();
        throw new Error("host view did not bind to 127.0.0.1");
    }
    const url = `http://127.0.0.1:${address.port}${page}`;
    process.stdout.write(`${url}\n`);
    if (!noOpen) {
        try {
            const command = process.platform === "darwin" ? "open" : "xdg-open";
            const browser = Bun.spawn([command, url], { stdout: "ignore", stderr: "ignore" });
            void browser.exited.then(code => {
                if (code !== 0) console.error("Could not launch the browser; use the printed URL.");
            });
        } catch {
            console.error("Could not launch the browser; use the printed URL.");
        }
    }
    return () => server.close();
}
