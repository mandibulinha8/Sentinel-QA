/** Identifier character set shared by id generation and validation. */

/** Crockford-like base32 body without i, l, o, u (see ids.ts). */
export const ID_PATTERN = /^[a-z][a-z0-9]*_[0-9a-hjkmnp-tv-z]{24}$/;