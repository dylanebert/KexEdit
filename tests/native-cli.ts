import { fileURLToPath } from "node:url";

export const cli = fileURLToPath(new URL("../scripts/kexedit-native.sh", import.meta.url));
