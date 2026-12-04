/**
 * The shape an address must have to be saved from Client Contacts, checked
 * the same way in the browser and in /api/contacts.
 *
 * Deliberately plain: one @, something on each side, a dot in the domain, and
 * none of the characters that turn up when an address is pasted out of an
 * email header ("Name <a@b.com>", "a@b.com; c@d.com"). A stricter check would
 * refuse real addresses; this one catches the slips people actually make.
 */
export const ADDRESS = /^[^\s@<>,;:"()[\]]+@[^\s@<>,;:"()[\]]+\.[^\s@<>,;:"()[\]]+$/;

/** At most this many addresses for one client, several times what anybody has. */
export const MOST_ADDRESSES = 10;

/** Trimmed, lower-cased and each once, the way contacts stores them. */
export function cleanAddresses(list: readonly string[]): string[] {
  return Array.from(new Set(list.map((e) => e.trim().toLowerCase()).filter((e) => e !== "")));
}

/** The ones that would be refused. */
export function badAddresses(list: readonly string[]): string[] {
  return list.filter((e) => e.length > 254 || !ADDRESS.test(e));
}
