// Napster's sound, both ways: 16-bit whole numbers, 16,000 a second, one channel.
// Shared by the server and the officer's browser.
export const SAMPLE_RATE = 16_000;
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const MAX_RECORDING_S = 30; // about as much as fits in one question
