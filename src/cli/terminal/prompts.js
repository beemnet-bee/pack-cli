/**
 * PACK — interactive prompts (Enquirer) with non-interactive fallbacks.
 * Password entry is hidden; ambiguity resolution offers a clear selector.
 */
import enquirerPkg from 'enquirer';
import { caps } from './theme.js';
import { PackError } from '../../core/errors.js';

const { Password, Select, Confirm } = enquirerPkg;

/** Hidden password entry (interactive only). */
export async function promptPassword(archiveName) {
  if (!caps.interactive) {
    throw new PackError(
      'ARCHIVE_ENCRYPTED_NO_PASSWORD',
      `Archive "${archiveName}" is password protected and no password can be collected (non-interactive terminal)`,
      { hint: 'Pipe the password: pack build ./app.zip apk --password-stdin < secret.txt' }
    );
  }
  const prompt = new Password({
    name: 'password',
    message: `Password for ${archiveName}:`,
    mask: '•'
  });
  try {
    const answer = await prompt.run();
    return answer;
  } catch {
    return null; // user aborted
  }
}

/** Choose a project root among ambiguous candidates. */
export async function promptProjectRoot(candidates) {
  if (!caps.interactive) return null;
  const prompt = new Select({
    name: 'root',
    message: 'Multiple projects found — which one should PACK build?',
    choices: candidates.slice(0, 8).map((c) => ({
      name: c.rel,
      message: `${c.rel}  (${c.signals.slice(0, 3).join(', ')})`,
      value: c.root
    }))
  });
  try {
    const answer = await prompt.run();
    const chosen = candidates.find((c) => c.rel === answer);
    return chosen || null;
  } catch {
    return null;
  }
}

/** Yes/No confirmation. */
export async function promptConfirm(message) {
  if (!caps.interactive) return false;
  try {
    return await new Confirm({ name: 'confirm', message }).run();
  } catch {
    return false;
  }
}
