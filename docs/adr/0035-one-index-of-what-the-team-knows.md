# ADR 0035: one index of what the team knows, searched by words and by meaning

Status: proposed. Extends ADR 0027; builds on ADR 0030 and ADR 0033.

## Context

ADR 0027 gave agents the team's pages and a search by words. `benchmarks/retrieval.py` asks that search 47 questions over 15 pages in English, Russian, Kazakh and Chinese. With the hub's search by stems (accounts, migration 0019) it finds, in the first five:

- 100% of the questions in a page's own words;
- 46% of the questions in other words ("login" for a page about "authentication");
- 16% of the questions asked in another language or script than the page.

A team writes in several languages at once, and nobody asks in the page's own words. The second and third numbers are what an agent meets.

Pages are also a small part of what a team knows. Decisions stay in the channel's chat and in rooms, and the work itself is in the services the team connected (ADR 0030). An agent should find all of it with one search, and nobody should find through an agent what they may not read themselves.

## Decision

### One index, of pieces

The hub keeps one index for everything searched. A row is a **piece**: a stretch of text small enough to answer one question, with where it came from.

- `source_kind` and `source_id`: a page, a chat thread, a room, or an item of a connector.
- `address`: the path a person would follow to it, such as `#backend > Deploying > Roll back`.
- The text, its hash, who wrote it and when it last changed.
- `scope`: who may find it (below).
- The text as a search by words reads it (migration 0019's three readings) and its embedding, with the name of the model that made it.

Each kind of source has its own way of cutting itself into pieces. The search is one.

### Pieces of a page

- A page is cut at its headings. A section is one piece when it fits in about 400 tokens; a longer one is cut at paragraphs and list items. A code block or a table is never cut.
- Short neighbouring sections are joined up to that size. Pieces do not overlap.
- The address is put before the text, for both readings. "Roll back with `make rollback`" does not say it is about the backend; its address does.
- A page's title and first paragraph are a piece of their own.
- Only a piece whose hash changed is embedded again. Pages are saved as they are typed, so a page is cut 30 to 60 seconds after its last edit, by a worker that takes jobs from a table of the same database.

### The model that reads meaning

An embedding model that knows the team's languages runs on the hub's own server, in a container of its own on the private network, behind a port of the hub (`Embedder`: pieces in, vectors out; a question in, a vector out). The text of a team's pages does not leave the server, and no organization's key is needed.

- The model is BGE-M3, chosen by the benchmark, not by a leaderboard. The numbers are in "Measured" below.
- Vectors are kept in the hub's PostgreSQL. One organization has thousands of pieces, so a search compares the question with every piece it may see: exact, and no index to tune. pgvector is not required: where the database offers it the hub uses it, and where it does not the hub compares the vectors itself (measured with the same answers, 142 ms at the median against 131 ms). pgvector and an approximate index come when an organization passes about 50 000 pieces.
- The model's container is an image of the hub's own (accounts, `deploy/embedder`): a small server with the API of Text Embeddings Inference, run read-only, without capabilities and without a way out to the internet. It took 1.84 GiB of memory with BGE-M3 on a laptop.
- Changing the model embeds every piece again in the background; the old vectors answer until the new ones are complete.
- When the model's container does not answer, the search goes by words alone and says so.

### A search

1. The agent gives the question and up to two other wordings (`also`, already in `context_search`).
2. The hub works out the scopes the asker may find (below) and puts them in the query's `WHERE`. Nothing outside them is ranked.
3. Each wording is searched twice, by words and by meaning, 30 pieces each.
4. The pages found by meaning come first, in their order; the pages only words found come after them. The two are not mixed by rank: that measured worse than meaning alone (see "Measured"). When the model does not answer, the search goes by words.
5. Pieces are folded into their sources: a source ranks by its best piece. The first eight come back, each with its kind, address, author, date and its best one or two pieces.

`context_read` takes a piece's address and returns that section, or the whole page as now.

### Who may find what

Rights are worked out on every search and are not stored with the vectors, so leaving an organization or a room takes effect on the next search.

- A piece's scope is its organization and, when it has one, its channel or its room.
- From a room, the pages of the room's own channel and of its organization are found by everyone in the room, as ADR 0027 already has it.
- Everything else (the chat, other rooms, connectors) is found from a room only when **every person in the room** may read it. The room's host tells the hub who is in the room, as it does for connectors. A person there without an account of the organization narrows the search to the pages above.
- Plural in the chat (ADR 0033) searches as the person who asked, in what the channel it answers in may show.
- Never indexed: direct chats, private rooms, personal connectors.
- A search is logged as a connector call is: who asked, on whose behalf, from which room, which sources came back. What was asked and what was found are not kept.

### Order of the sources

1. Pages (this ADR's first step).
2. Every connector of the channel asked live, beside the index, and merged with it.
3. The channel's chat, as threads: a topic, or neighbouring messages, is one source. A room, as its briefing and the agent's closing answers, not its log.
4. The connectors that matter most, copied into the index one at a time: a first load, changes and deletions followed, and the connector's rights carried over.

Steps 2 to 4 each get an ADR of their own.

## Measured

Two models, on the benchmark's 15 pages cut into 20 pieces as above, on the CPU of an Apple M-series laptop (11 December 2026). Found in the first five, and as the first:

| Search | Own words | Other words | Another language |
|---|---|---|---|
| By words alone | 100% / 100% | 38% / 0% | 16% / 11% |
| BGE-M3, by meaning alone | 100% / 100% | 100% / 77% | 100% / 89% |
| Qwen3-Embedding-0.6B, by meaning alone | 100% / 100% | 100% / 85% | 100% / 74% |
| BGE-M3 and words, plain rank fusion | 100% / 100% | 100% / 46% | 89% / 58% |

| Model | A question, median | Memory of the process | Vector |
|---|---|---|---|
| BGE-M3 | 86 ms | 1.7 GB | 1024 |
| Qwen3-Embedding-0.6B | 233 ms | 2.2 GB | 1024 |

- Both models find every question in the first five, in all four languages and in Kazakh written in Latin letters. Fifteen pages are a small shelf: a real organization's numbers will be lower, and the benchmark has to grow before they are trusted.
- **BGE-M3 is taken**: it is first more often across languages, which is the larger gap, answers in a third of the time, and needs less memory. Qwen3 loaded in half precision on this CPU, so its time may be unfair to it.
- **Mixing the two searches by rank made the search worse than meaning alone.** For a question in another language the search by words returns pages that share only small words with it, and fusion by rank gives those the same weight as a real match. Weighing meaning five times over words, and letting words count only for words rare in the pages, still put the right page first less often than meaning alone. So meaning goes first and words fill in after it.
- The benchmark then got four pages that differ in little but a name (`PLRL-142`, `E4102`) and five questions that name one, which is where words were expected to win. BGE-M3 alone put the right page first for all five in the laptop run, and for four of five through the hub.
- No page is dropped for being far from the question. The closeness of the right piece went as low as 0.31, and off-topic questions ("weather in Paris tomorrow") reached 0.31 to 0.36: there is no line between them yet.

Through the hub itself (accounts, branch `feat/context-index`: PostgreSQL 17 with pgvector, BGE-M3 behind the embedder's port), 19 pages and 52 questions, found in the first five and as the first:

| Kind | By words | By meaning first |
|---|---|---|
| Own words | 100% / 90% | 100% / 95% |
| Other words | 46% / 8% | 100% / 77% |
| Another language | 16% / 11% | 95% / 89% |

A search through the hub took 142 ms at the median. Kazakh in Cyrillic was found every time; in Latin letters one question of two. The section that answers was named for three questions of five.

## Consequences

- The hub's database needs no change, and the server needs room for the model: about 2 GB of memory and 3 GB of disk. If it has none, the model runs on a second machine of the same private network.
- The fake hub keeps its search by words and returns the new shape, so the client and the agent are tested without a model.
- `ContextHit` gains the piece's address and the source's kind; the wire contract (ADR 0024) changes with it.
- A person in a room without an account of the organization makes the room's agent find less. That is the price of no leak through a shared room.
- The tests of `tests/integration/test_context_search_leaks.py` grow with every source: a source is not searched until they cover it.
- Kazakh has no stemmer in PostgreSQL and little text in any model's training. Its numbers are watched apart from the others, and the agent's other wordings are its second chance.

## Not decided here

- Whether a hub a customer runs themselves ships the model with it.
- Private channels. Without them a team cannot keep a channel's pages and chat from the rest of the organization.
- A second ranking pass over the first thirty pieces, and context written for a piece by a model. Both wait for numbers that show they are needed.
