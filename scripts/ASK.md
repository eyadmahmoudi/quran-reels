# The Ask tab

The user writes a question, a feeling or a part of a verse. The answer comes in
the same language, with the verses it is based on in cards below it.

```
question (300 characters at most)
   ↓
[browser]  if the search model of the concept tab is already loaded:
           adds the keys of verses with a near meaning (30 at most)
   ↓  POST /api/ask  { question, verse_keys }
[server]   1. checks the question, the keys and the limit per IP address
           2. asks the model for Arabic search terms
           3. searches the Quran (lib/arabic-search.ts)
           4. asks the model for the answer, with the 24 best verses
           5. checks the answer (lib/ask-answer.ts)
   ↓  { answer, cited_verses }
[browser]  shows the answer, a warning line and the verse cards
```

## What keeps it honest

- The browser can only send verse **keys**. The text always comes from
  `public/embeddings/verses-meta.json`, on the server.
- The model may not write the text of a verse. Long quotes in its answer are
  removed, and the cards show our own text.
- Citations of verses that the model did not receive are removed.
- Under every answer: «إجابة آلية قد تخطئ، راجع أهل العلم في الأحكام».

## Setup

`GROQ_API_KEY` is needed. `GROQ_MODEL` is optional (default
`openai/gpt-oss-120b`). See the [README](../README.md). Redeploy after a change.

The default model thinks before it answers. `lib/groq.ts` asks for little
reasoning, keeps it out of the answer, and leaves enough tokens for both.

One question uses about 6,000 tokens. Look at the limits page of your Groq
account: with a limit of 8,000 tokens per minute, about one question per minute
works. Users then see "الخدمة مشغولة الآن".

## When something fails

Users only see a short message in Arabic. The details are in the Vercel logs,
after `[ask]`.
