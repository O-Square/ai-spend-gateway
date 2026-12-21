#!/usr/bin/env node
// Prints a new gateway API key and the hash that goes into config/gateway.json.
// Give the key to the app (as its OpenAI API key); put only the hash in the config.
import { createHash, randomBytes } from 'node:crypto';

const key = 'sk-gw-' + randomBytes(24).toString('base64url');
const hash = createHash('sha256').update(key, 'utf8').digest('hex');
console.log(`key:  ${key}\nhash: ${hash}`);
