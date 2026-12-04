// Stands in for VoiceGuidance when a check only needs to know what was said.
export const spoken: string[] = [];
export function speakNotice(text: string) {
    spoken.push(text);
}
export function speak(text: string) {
    spoken.push(text);
}
