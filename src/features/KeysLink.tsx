import { goTo } from "../nav";

/** Shown wherever a key is needed: says what is missing and takes the user to the Keys page. */
export default function KeysLink({ what, children }: { what: string; children?: React.ReactNode }) {
  return (
    <div className="keys-link">
      <p className="hint">
        {children ?? `${what} is not added yet.`} All keys and accounts are added in one place: the Keys page, with step-by-step
        directions.
      </p>
      <button className="primary" onClick={() => goTo("keys")}>
        Add it on the Keys page
      </button>
    </div>
  );
}
