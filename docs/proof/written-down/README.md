# What a call leaves behind, checked line by line

One sample call, 24 December 2026: an agent as Alfred with the `/alfred` rules of this change, on a copy
of the repo, and a made-up user. Nothing was filed. `ticket.md` is the draft it left, as it left it.

| The user said | On the ticket |
|---|---|
| "I want to see my sleepers. They go quiet and I forget them." | Goal; Why, first line |
| "A sleeper is what I call a ticket that has sat waiting for another ticket for more than a week." | Words: Sleeper |
| "Put them in the catch-up report, in a group of their own, with a nudge at the top." | Goal |
| "A nudge is one line that names the oldest sleeper and says what it's stuck on." | Words: Nudge; done criterion 4 |
| "Top of the group, not the whole report." | Decided, 1st |
| "Keep them showing on quiet days" | Decided, 2nd; done criterion 5 |
| "and move them out of the being worked on bit." | Decided, 3rd; done criterion 1 |
| "Count from when it started to wait, not from my yes, because a ticket I approve late has already been forgotten." | Decided, 4th, with the reason; done criterion 2 |
| "Never drop or close a sleeper by itself, however old. A tool once closed a month of my ideas on its own." (the big one) | Decided, 5th, with the reason; done criterion 7 |
| "Leave the strays out of it." | Out of scope; done criterion 6 |
| "A stray is a ticket I filed by hand on GitHub, one that never went through you." | Words: Stray |
| "Two equally old, the exact wording, whatever else is open, your call." | Guesses, seven, all marked as such and read back |

Nothing the user said is missing, and nothing they didn't say stands as theirs: what Alfred settled is
under Guesses.

The same call under the rules before, up to the strays, kept the answers, the reasons and the guesses
too. It explained its two words in the goal, by its own choice: no rule asked for it. "Stray" wasn't
tried there. So what was missing is the rule for words, a place for them, and that Alfred looks at earlier
tickets for a word or a decision.

Where to find it all later: on the ticket, on GitHub, which `gh issue list --state all --search "<word>"`
finds. Alfred in the app can't search GitHub, so there he only knows the words `docs/` has.
