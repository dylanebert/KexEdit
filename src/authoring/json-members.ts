type Container = { path: string; members: Set<string>; name: string } | { path: string; index: number };

/** Scan text already accepted by JSON.parse, where repeated names still exist. */
export function checkJsonMembers(text: string, duplicate: (path: string, name: string) => never): void {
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
}
