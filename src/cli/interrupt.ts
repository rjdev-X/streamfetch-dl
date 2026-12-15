import pc from 'picocolors';
import { AbortError } from '../errors.js';
import { EXIT } from './output.js';

/** First Ctrl+C cancels cleanly; the second one forces exit. Returns a function that removes the handler. */
export function installInterruptHandler(controller: AbortController): () => void {
  let presses = 0;
  const handler = () => {
    presses++;
    if (presses === 1) {
      process.stderr.write(`\n${pc.yellow('Cancelling… (press Ctrl+C again to force quit)')}\n`);
      controller.abort(new AbortError('Cancelled by user'));
    } else {
      process.exit(EXIT.CANCELLED);
    }
  };
  process.on('SIGINT', handler);
  process.on('SIGTERM', handler);
  return () => {
    process.off('SIGINT', handler);
    process.off('SIGTERM', handler);
  };
}
