export interface NetscapeRow {
  domain: string;
  name: string;
  value: string;
  expires: number;
}
export function parseNetscape(text: string): NetscapeRow[];
export function toSessionHeader(text: string, nowSec?: number): string | undefined;
export function mergeSessions(existing: string[], added: string[]): string[];
export function encryptSessions(sessions: string[], key?: Buffer): { key: Buffer; payload: Buffer };
export function decryptModule(source: string): string[];
export function renderModule(parts: { key: Buffer; payload: Buffer }): string;
