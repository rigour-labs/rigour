/** Adds an item to the list a map keeps under a key. */
export function gather<K, V>(lists: Map<K, V[]>, key: K, item: V): void {
    const list = lists.get(key);
    if (list) list.push(item);
    else lists.set(key, [item]);
}
