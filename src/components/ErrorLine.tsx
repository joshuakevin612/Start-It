import { useState } from "react";
import { plainError } from "../lib/errors";
import "./components.css";

/** An error as one plain sentence, with the original text one click away. */
export default function ErrorLine({ error }: { error: unknown }) {
  const [shown, setShown] = useState(false);
  const e = plainError(error);
  return (
    <span className="err-line">
      <span>{e.message}</span>
      {e.details && (
        <button type="button" aria-expanded={shown} onClick={() => setShown((v) => !v)}>
          {shown ? "Hide details" : "Show details"}
        </button>
      )}
      {shown && e.details && <pre className="err-details">{e.details}</pre>}
    </span>
  );
}
