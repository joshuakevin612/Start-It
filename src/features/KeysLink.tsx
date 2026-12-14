import { goTo } from "../nav";

/** Shown wherever a key is needed: says what is missing and takes the user to the Keys page. */
export default function KeysLink({ what, children }: { what: string; children?: React.ReactNode }) {
  return (
    <div className="keys-link">
      <p className="hint">
        {children ?? `${what} is not added yet.`} The Keys page shows how.
      </p>
      <button onClick={() => goTo("keys")}>
        Add it on the Keys page
      </button>
    </div>
  );
}
