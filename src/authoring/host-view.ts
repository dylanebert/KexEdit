import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { hostViewExchange, hostViewOffsetHeader, hostViewPage, hostViewRide } from "./host-view-route";

/** Serve the built editor and a read-only snapshot of the host's committed document. */
export async function serveHostView(readRide: () => Promise<string>, { noOpen, offsetMeters, root }: { noOpen: boolean; offsetMeters: number; root?: string }) {
    const token = randomBytes(32).toString("base64url");
    let active = false;
    const session = randomBytes(32).toString("base64url");
    const matches = (value: string | undefined, expected: string) => {
        const bytes = Buffer.from(value ?? "");
        return bytes.length === expected.length && timingSafeEqual(bytes, Buffer.from(expected));
    };
    const server = await preview({
        root,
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
                    if (req.url === hostViewExchange && req.method === "POST") {
                        res.setHeader("Cache-Control", "no-store");
                        if (req.headers.origin !== `http://${authority}` || active ||
                            !matches(req.headers.authorization, `Bearer ${token}`)) {
                            res.writeHead(403).end();
                            return;
                        }
                        active = true;
                        res.writeHead(200, { "Content-Type": "text/plain" }).end(session);
                        return;
                    }
                    if (req.method !== "GET") {
                        res.writeHead(405).end();
                        return;
                    }
                    if (/^\/assets\/[\w.-]+\.(?:js|css|wasm)$/.test(req.url ?? "")) {
                        next();
                        return;
                    }
                    res.setHeader("Cache-Control", "no-store");
                    if (req.url === hostViewRide) {
                        if (!active || !matches(req.headers.authorization, `Bearer ${session}`)) {
                            res.writeHead(403).end();
                            return;
                        }
                        void readRide().then(
                            text => res.writeHead(200, {
                                "Content-Type": "application/json",
                                [hostViewOffsetHeader]: String(offsetMeters),
                            }).end(text),
                            () => res.writeHead(500).end(),
                        );
                    } else if (req.url === hostViewPage) {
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
    const url = `http://127.0.0.1:${address.port}${hostViewPage}#${token}`;
    process.stdout.write(`${url}\n`);
    if (!noOpen) {
        try {
            const command = process.platform === "darwin" ? "open" : "xdg-open";
            const browser = Bun.spawn([command, url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
            void browser.exited.then(code => {
                if (code !== 0) console.error("Could not launch the browser; use the printed URL.");
            });
        } catch {
            console.error("Could not launch the browser; use the printed URL.");
        }
    }
    return () => server.close();
}
