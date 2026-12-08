/**
 * Text a model wrote, made safe to post as a pull request comment: an `@name` outside code would notify that person
 * or team. A zero-width joiner after the `@` keeps it readable and stops the notification; code spans and fenced
 * blocks are left as written (GitHub never notifies from code, and their text must stay exact). Markdown otherwise stays.
 */
const CODE = /(`+)[\s\S]*?\1|^~{3,}[^\n]*\n[\s\S]*?^~{3,}/gm;
const MENTION = /@(?=[A-Za-z0-9])/g;
const ZWJ = '‍';

export function withoutMentions(text: string): string {
    let out = '';
    let last = 0;
    for (const code of text.matchAll(CODE)) {
        out += text.slice(last, code.index).replace(MENTION, '@' + ZWJ) + code[0];
        last = code.index! + code[0].length;
    }
    return out + text.slice(last).replace(MENTION, '@' + ZWJ);
}
