type Container = { path: string; members: Set<string>; name: string } | { path: string; index: number };

/** Validate syntax before scanning the original text for repeated names. */
export function parseUniqueJson(text: string, duplicate: (path: string, name: string) => never, malformed?: () => never): unknown {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (error) {
        if (malformed) malformed();
        throw error;
    }
    const containers: Container[] = [];
    for (let i = 0; i < text.length; i++) {
        const parent = containers[containers.length - 1];
        const token = text[i];
        if (token === "{" || token === "[") {
            const path = !parent ? "" : "index" in parent ? `${parent.path}[${parent.index}]`
                : parent.path ? `${parent.path}.${parent.name}` : parent.name;
            containers.push(token === "{" ? { path, members: new Set(), name: "" } : { path, index: 0 });
        } else if (token === "}" || token === "]") containers.pop();
        else if (token === "," && parent && "index" in parent) parent.index++;
        else if (token === '"') {
            const start = i++;
            while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
            if (!parent || !("members" in parent)) continue;
            let next = i + 1;
            while (next < text.length && " \r\n\t".includes(text[next])) next++;
            if (text[next] !== ":") continue;
            const name: string = JSON.parse(text.slice(start, i + 1));
            if (parent.members.has(name)) duplicate(`${parent.path || "root"}.${name}`, name);
            parent.members.add(name);
            parent.name = name;
        }
    }
    return value;
}
