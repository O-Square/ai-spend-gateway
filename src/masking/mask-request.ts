import type { ChatCompletion, ChatRequest } from '../openai/chat-schema.js';
import type { Masker } from './masker.js';

/**
 * Masks the text of every message, whether its content is a string or a
 * list of parts. Non-text parts (images) pass through untouched: masking
 * doesn't see into them, which is one more reason it is a second line of
 * defence and not the only one.
 */
export function maskRequest(request: ChatRequest, masker: Masker): ChatRequest {
  if (!masker.active) return request;
  return {
    ...request,
    messages: request.messages.map((message) => {
      const { content } = message;
      if (typeof content === 'string') {
        return { ...message, content: masker.mask(content) };
      }
      if (Array.isArray(content)) {
        return {
          ...message,
          content: content.map((part) =>
            part.type === 'text' && typeof part.text === 'string'
              ? { ...part, text: masker.mask(part.text) }
              : part,
          ),
        };
      }
      return message;
    }),
  };
}

/** Puts the original values back into every choice of an answer. */
export function restoreCompletion(
  completion: ChatCompletion,
  masker: Masker,
): ChatCompletion {
  if (masker.count === 0) return completion;
  return {
    ...completion,
    choices: completion.choices.map((choice) => ({
      ...choice,
      message: {
        ...choice.message,
        content:
          typeof choice.message.content === 'string'
            ? masker.restore(choice.message.content)
            : choice.message.content,
      },
    })),
  };
}
