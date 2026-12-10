/**
 * A skip's condition that holds only on some platforms, runtime versions or installs, or with some environment: a
 * test turned off where it cannot run, not turned off. Python (`sys.platform`, `sys.version_info`, `importorskip`) and
 * JS/TS (`process.platform`, `os.platform()`, `process.versions`, `process.env.X`) alike. A condition that is always
 * true (`skipIf(true)`) or no condition at all (a bare `.skip`) is not one of these.
 */
export const PLATFORM_CONDITION = new RegExp([
    /\bsys\.platform\b|\bplatform\.(?:system|machine|python_implementation)\b|\bsys\.version_info\b|\bos\.name\b|\bimportorskip\b/.source,
    /\bprocess\.(?:platform|arch|versions?|env)\b|\bos\.(?:platform|type|arch|release)\s*\(/.source,
    /\bwin32\b|\bdarwin\b|\bIS_(?:WINDOWS|MAC|LINUX)\b/.source,
].join('|'), 'i');
