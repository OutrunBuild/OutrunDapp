/**
 * Empty state for tabs whose contracts deploy with governance-chain settlement: the tab
 * renders from the view chain's locked/unlocked stage, so a missing vault or DAO means the
 * governance chain has not settled Genesis yet (absent, not errored). Shared by the Yield
 * Vault and DAO panels so both hold the same footprint and tell the same story.
 */
export function PendingDeployment({ label, note }: { label: string; note: string }) {
  return (
    <div className="pending-deployment">
      <p className="pending-deployment__status">
        <span className="pending-deployment__mark" aria-hidden="true" />
        {label}
      </p>
      <p className="pending-deployment__note">{note}</p>
    </div>
  )
}
