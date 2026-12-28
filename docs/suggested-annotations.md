# Suggested annotations

A language model can read an article and suggest annotations, such as case
individuals, their variants and phenotypes. This page compares the three ways
to run one and explains how to set each up. Making and reviewing suggestions in
the sidebar is covered in the
[user guide](user-guide.md#3a-suggested-annotations).

All three save their suggestions to AnnCur as a batch for one of your groups.
The group reviews them in the sidebar, and nothing becomes an annotation until
someone saves it.


## Choosing a way

|                          | Sidebar button            | Claude Code skill      | `apps/suggester` command  |
| ------------------------ | ------------------------- | ---------------------- | ------------------------- |
| Good for                 | The page or PDF open now  | One article, read closely for a gene of interest | Many articles, or scheduled runs |
| Model                    | One the administrator has listed, often on your own computer (Ollama, LM Studio) | Claude, through your own Claude Code account | Any server with an OpenAI-compatible API, local or hosted |
| The article's text goes  | From your browser to that model | To Claude, through Claude Code | To that server |

The sidebar cannot use Claude or OpenAI directly. It sends no API key, so that
keys are never held in the browser. To have Claude suggest annotations, use the
skill.


## The sidebar button

An administrator lists the models in the `EXTRACT_ENDPOINTS` setting
([operator guide](operator-guide.md#7-operating-notes)). Until then the button
is not shown. If the administrator offers a model on your own computer, see
[Running the model on your own computer](user-guide.md#running-the-model-on-your-own-computer).


## The Claude Code skill

1. Get a checkout of this repository and run `pnpm install` in it.
2. Set `ANNCUR_API` to your AnnCur address.
3. Set `ANNCUR_TOKEN` to an access token, which you make on your account page on the
   management site (your name at the top). It is needed only to post a batch and to look up variant IDs.
4. Open the checkout in [Claude Code](https://code.claude.com/docs) and ask, for
   example, "Suggest annotations for PMC1234567, gene MYH7".

The skill drafts and checks the batch. It posts the batch only if you ask it to
and name the group. It also takes PDFs, and web pages saved from your browser.


## The command

[The suggester's README](../apps/suggester/README.md) covers its service
account, its options and API keys for hosted models.


## Comparing models

`pnpm --filter @anncur/extract eval -- --endpoint URL --model NAME` runs the
suggestion pipeline over a small set of invented case reports, and reports how
its suggestions compare with the expected ones. Try real articles too before
choosing a model. See [the corpus README](../packages/extract/corpus/README.md).
