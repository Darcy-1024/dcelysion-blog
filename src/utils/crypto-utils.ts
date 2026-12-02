const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const encoder = new TextEncoder();

function additionalData(id: string): Uint8Array<ArrayBuffer> {
	const canonicalId = decodeURIComponent(id)
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.trim()
		.toLowerCase();
	return encoder.encode(`dcelysion:post:v2:${canonicalId}`);
}

async function deriveKey(
	password: string,
	salt: Uint8Array<ArrayBuffer>,
	usage: KeyUsage,
) {
	const { subtle } = globalThis.crypto;
	const material = await subtle.importKey(
		"raw",
		encoder.encode(password),
		"PBKDF2",
		false,
		["deriveKey"],
	);
	return subtle.deriveKey(
		{ name: "PBKDF2", salt, iterations: 310_000, hash: "SHA-256" },
		material,
		{ name: "AES-GCM", length: 256 },
		false,
		[usage],
	);
}

export async function encryptContent(
	html: string,
	password: string,
	id: string,
): Promise<string> {
	const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
	const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH));
	const ciphertext = new Uint8Array(
		await globalThis.crypto.subtle.encrypt(
			{
				name: "AES-GCM",
				iv,
				additionalData: additionalData(id),
				tagLength: 128,
			},
			await deriveKey(password, salt, "encrypt"),
			encoder.encode(html),
		),
	);
	const payload = new Uint8Array(SALT_LENGTH + IV_LENGTH + ciphertext.length);
	payload.set(salt);
	payload.set(iv, SALT_LENGTH);
	payload.set(ciphertext, SALT_LENGTH + IV_LENGTH);
	return `v2.${Buffer.from(payload).toString("base64")}`;
}

export async function decryptContent(
	envelope: string,
	password: string,
	id: string,
): Promise<string> {
	if (!envelope.startsWith("v2."))
		throw new Error("Unsupported encrypted content version");
	const payload = Uint8Array.from(atob(envelope.slice(3)), (char) =>
		char.charCodeAt(0),
	);
	const offset = SALT_LENGTH + IV_LENGTH;
	if (payload.length < offset + TAG_LENGTH)
		throw new Error("Truncated encrypted content");
	const salt = payload.slice(0, SALT_LENGTH);
	const iv = payload.slice(SALT_LENGTH, offset);
	const content = await globalThis.crypto.subtle.decrypt(
		{ name: "AES-GCM", iv, additionalData: additionalData(id), tagLength: 128 },
		await deriveKey(password, salt, "decrypt"),
		payload.subarray(offset),
	);
	return new TextDecoder().decode(content);
}
