// An ordinary app that drafts support replies with the official OpenAI SDK.
//
// The only gateway-specific lines are in the client's constructor: the base
// URL, the gateway key instead of a provider key, and the tags as default
// headers. Nothing else in the app knows the gateway exists.
//
//   docker compose up -d      (or: pnpm dev in the repo root)
//   cd examples/sample-app && npm install && npm start
import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: process.env.GATEWAY_URL ?? 'http://localhost:3000/v1',
  apiKey: process.env.GATEWAY_KEY ?? 'sk-gw-demo-acme',
  defaultHeaders: {
    'X-Gateway-Team': 'support',
    'X-Gateway-Feature': 'reply-drafts',
  },
});

const ticket = {
  customer: 'cus_1042',
  message:
    'Hi, my name is Lea Martin. Order 4471, the blender, has not arrived. You can reach me at lea.martin@example.com.',
};

// A normal call. The customer tag is per request, so it goes on the call.
const completion = await client.chat.completions.create(
  {
    model: 'auto',
    messages: [
      {
        role: 'system',
        content: 'Draft a short, friendly reply for a support agent to review.',
      },
      { role: 'user', content: ticket.message },
    ],
  },
  { headers: { 'X-Gateway-Customer': ticket.customer } },
);
console.log('Draft:', completion.choices[0].message.content);

// A streamed call, unchanged too.
process.stdout.write('Streamed: ');
const stream = await client.chat.completions.create({
  model: 'auto',
  stream: true,
  messages: [
    { role: 'user', content: 'Thank the customer for their patience.' },
  ],
});
for await (const chunk of stream)
  process.stdout.write(chunk.choices[0]?.delta?.content ?? '');
process.stdout.write('\n');

// What did that cost, and who paid? Ask the gateway, not the provider.
const res = await fetch(`${client.baseURL}/reports/monthly?format=text`, {
  headers: { Authorization: `Bearer ${client.apiKey}` },
});
console.log('\n' + (await res.text()).split('\n').slice(0, 4).join('\n'));
