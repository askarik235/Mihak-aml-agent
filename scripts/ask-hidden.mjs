// Typing a password in the terminal, for the demo login scripts. It never
// appears on screen, in a file or in the shell history.
import { createInterface } from "node:readline";

/** Asks twice. null = cancelled, different, or too short (says which). */
export async function askNewPassword(question) {
  const first = await askHidden(question);
  if (first === null) return null;
  const second = await askHidden("Type it again: ");
  if (second === null) return null;
  if (first !== second) {
    console.error("The two don't match. Nothing changed.");
    return null;
  }
  if (first.length < 12) {
    console.error("Use at least 12 characters. Nothing changed.");
    return null;
  }
  return first;
}

// Reads one line without echoing the keys. null = input ended (Ctrl+C/D).
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let answered = false;
    process.stdout.write(question);
    rl._writeToOutput = () => {}; // swallow the echo of every key
    rl.question("", (answer) => {
      answered = true;
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    rl.on("close", () => {
      if (!answered) {
        process.stdout.write("\nCancelled. Nothing changed.\n");
        resolve(null);
      }
    });
  });
}
