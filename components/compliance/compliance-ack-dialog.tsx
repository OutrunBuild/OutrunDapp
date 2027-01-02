'use client';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { getCopy } from '@/components/global/copy';
import { localePath } from '@/components/global/routes';
import { LEGAL_PATHS, LEGAL_TERMS_VERSION } from '@/lib/compliance/legal-config';
import type { Locale } from '@/lib/data/types';

export interface ComplianceAckDialogProps {
  locale: Locale;
  open: boolean;
  updatedFromVersion: string | null;
  termsChecked: boolean;
  riskChecked: boolean;
  onToggleTerms: (checked: boolean) => void;
  onToggleRisk: (checked: boolean) => void;
  onConfirm: () => void;
  onDismiss: () => void;
}

export function ComplianceAckDialog({
  locale,
  open,
  updatedFromVersion,
  termsChecked,
  riskChecked,
  onToggleTerms,
  onToggleRisk,
  onConfirm,
  onDismiss,
}: ComplianceAckDialogProps) {
  const copy = getCopy(locale);
  const compliance = copy.compliance;
  const canConfirm = termsChecked && riskChecked;
  const termsHref = localePath(locale, LEGAL_PATHS.terms);
  const privacyHref = localePath(locale, LEGAL_PATHS.privacy);
  const riskHref = localePath(locale, LEGAL_PATHS.risk);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onDismiss();
      }}
    >
      <DialogContent className="compliance-dialog">
        <p className="compliance-dialog__eyebrow">
          {compliance.versionLabel} <span data-numeric="">v{LEGAL_TERMS_VERSION}</span>
        </p>

        <DialogTitle className="compliance-dialog__title">{compliance.dialogTitle}</DialogTitle>

        <p className="compliance-dialog__lead">{compliance.dialogLead}</p>

        {updatedFromVersion ? (
          <p className="compliance-dialog__updated" role="status">
            {compliance.updatedBanner
              .replace('{previous}', updatedFromVersion)
              .replace('{current}', LEGAL_TERMS_VERSION)}
          </p>
        ) : null}

        <ul className="compliance-dialog__list">
          {compliance.highlights.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>

        <div className="compliance-dialog__checks">
          <div className="compliance-dialog__check">
            <input
              id="compliance-check-terms"
              type="checkbox"
              className="compliance-dialog__checkbox"
              checked={termsChecked}
              onChange={(event) => onToggleTerms(event.target.checked)}
            />
            <label htmlFor="compliance-check-terms" className="compliance-dialog__check-label">
              {compliance.checkTermsLead}
              <a
                href={termsHref}
                target="_blank"
                rel="noopener noreferrer"
                className="compliance-dialog__link"
              >
                {copy.common.terms}
              </a>
              {compliance.checkTermsAnd}
              <a
                href={privacyHref}
                target="_blank"
                rel="noopener noreferrer"
                className="compliance-dialog__link"
              >
                {copy.common.privacy}
              </a>
              {compliance.checkTermsTrail}
            </label>
          </div>

          <div className="compliance-dialog__check">
            <input
              id="compliance-check-risk"
              type="checkbox"
              className="compliance-dialog__checkbox"
              checked={riskChecked}
              onChange={(event) => onToggleRisk(event.target.checked)}
            />
            <label htmlFor="compliance-check-risk" className="compliance-dialog__check-label">
              {compliance.checkRiskLabel}
              <a
                href={riskHref}
                target="_blank"
                rel="noopener noreferrer"
                className="compliance-dialog__link"
              >
                {copy.common.risk}
              </a>
              {compliance.checkTermsTrail}
            </label>
          </div>
        </div>

        <div className="compliance-dialog__actions">
          <Button type="button" variant="outline" onClick={onDismiss}>
            {compliance.cancelCta}
          </Button>
          <Button type="button" variant="default" disabled={!canConfirm} onClick={onConfirm}>
            {compliance.confirmCta}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
