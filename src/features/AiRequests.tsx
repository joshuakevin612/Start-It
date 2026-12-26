import { useCallback, useEffect, useState } from "react";
import ErrorLine from "../components/ErrorLine";
import SearchList from "../components/SearchList";
import { api, type ModelCall } from "../ipc";
import { plainError } from "../lib/errors";
import { useStore } from "../store";

/** AI companies count pieces of words; about three words for every four pieces. */
const inWords = (pieces: number | null) => (pieces === null ? null : Math.max(1, Math.round((pieces * 0.75) / 10) * 10));
const amount = (cost: number) => (cost < 0.01 ? "less than $0.01" : `about $${cost.toFixed(2)}`);
const seconds = (ms: number) => (ms < 1000 ? "under a second" : ms < 60_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

const Fact = ({ name, children }: { name: string; children: React.ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

/** Everything StartIt asked an AI to do: what for, who answered, what it cost. */
export default function AiRequests() {
  const fail = useStore((s) => s.fail);
  const [calls, setCalls] = useState<ModelCall[] | null>(null);
  const load = useCallback(() => void api.modelCalls().then(setCalls, fail), [fail]);
  useEffect(load, [load]);
  const cost = calls?.reduce((sum, c) => sum + (c.cost_estimate ?? 0), 0) ?? 0;

  return (
    <details className="more ai-requests" onToggle={(e) => e.currentTarget.open && load()}>
      <summary>
        <span>
          AI requests
          <small>{!calls ? "" : calls.length === 0 ? "None yet" : `${calls.length >= 500 ? "Last 500" : calls.length}${cost > 0 ? `, ${amount(cost)}` : ""}`}</small>
        </span>
      </summary>
      {calls && (
        <SearchList
          label="Search AI requests"
          empty="Nothing has been sent to an AI yet."
          items={calls.map((c) => {
            const read = inWords(c.input_tokens);
            const wrote = inWords(c.output_tokens);
            const who = c.provider || "An AI account you removed";
            const stopped = c.error === "stopped by you";
            return {
              id: c.id,
              at: c.at,
              title: c.purpose || "Earlier request",
              failed: !!c.error && !stopped,
              tag: stopped ? "You stopped it" : c.error ? "Failed" : "",
              words: [who, c.model, c.error ? `failed ${plainError(c.error).message}` : "worked", stopped ? "stopped" : ""].join(" "),
              body: (
                <>
                  {c.error && !stopped && (
                    <p className="warn">
                      <ErrorLine error={c.error} />
                    </p>
                  )}
                  <dl className="facts">
                    <Fact name="Answered by">{who}</Fact>
                    <Fact name="Took">{seconds(c.latency_ms)}</Fact>
                    {read !== null && <Fact name="Read">about {read.toLocaleString()} words</Fact>}
                    {wrote !== null && <Fact name="Wrote">about {wrote.toLocaleString()} words</Fact>}
                    {c.cost_estimate !== null && <Fact name="Cost">{amount(c.cost_estimate)} (estimate)</Fact>}
                  </dl>
                </>
              ),
            };
          })}
        />
      )}
    </details>
  );
}
