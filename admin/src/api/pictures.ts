import { RawBody, apiUrl, request } from './client';

/** A built-in flag. `key` is what a question stores; it says nothing about the country. */
export interface Flag {
  code: string;
  key: string;
  name: { en: string; am: string };
}

export const pictureUrl = (key: string) => apiUrl(`/v1/pictures/${encodeURIComponent(key)}`);

export const listFlags = async (): Promise<Flag[]> => (await request<{ flags: Flag[] }>('GET', '/v1/admin/pictures/flags')).flags;

/** Sends the bytes only, so a file name such as "kenya.png" never leaves the computer. */
export const uploadPicture = async (file: File): Promise<string> =>
  (await request<{ key: string }>('POST', '/v1/admin/pictures', { body: new RawBody(file, file.type) })).key;

/** The server downloads the picture and keeps its own copy, so the link may stop working later. */
export const addPictureLink = async (url: string): Promise<string> =>
  (await request<{ key: string }>('POST', '/v1/admin/pictures/link', { body: { url } })).key;

export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;
