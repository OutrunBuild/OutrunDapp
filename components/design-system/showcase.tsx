import Link from 'next/link'

import type { Locale, VerseStage } from '@/lib/data/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { OutrunShell } from '../global/app-shell'
import { getCopy } from '../global/copy'
import { localePath } from '../global/routes'
import { ProgressMeter, SectionHeading, StageBadge } from '../global/signal-ui'
import { ComplianceAckSpecimen } from './compliance-ack-specimen'
import { TxActivitySpecimen } from './tx-activity-specimen'

const STAGES: readonly VerseStage[] = ['genesis', 'locked', 'unlocked', 'refund']

const COLOR_ROLES = [
  { token: '--color-bg', zh: '页面底', en: 'Page background' },
  { token: '--color-surface', zh: '面板', en: 'Surface' },
  { token: '--color-surface-raised', zh: '抬升面板', en: 'Raised surface' },
  { token: '--color-surface-inset', zh: '凹陷面板', en: 'Inset surface' },
  { token: '--accent-primary', zh: '黄 · 主行动', en: 'Yellow · primary action' },
  { token: '--accent-link', zh: '青 · 功能/选中', en: 'Cyan · function / selection' },
  { token: '--accent-echo', zh: '品红 · 回声层', en: 'Magenta · echo layer' },
  { token: '--color-success', zh: '成功', en: 'Success' },
  { token: '--color-warning', zh: '警告', en: 'Warning' },
  { token: '--color-danger', zh: '危险', en: 'Danger' },
] as const

const TYPE_ROLES = [
  { className: 'ds-type-display', zh: '展示标题 · Saira Condensed', en: 'Display · Saira Condensed' },
  { className: 'ds-type-body', zh: '正文 · IBM Plex Sans', en: 'Body · IBM Plex Sans' },
  { className: 'ds-type-data', zh: '数据 · IBM Plex Mono', en: 'Data · IBM Plex Mono' },
] as const

const TONES = ['success', 'warning', 'danger', 'neutral'] as const

const COPY = {
  zh: {
    title: '设计系统',
    intro: '暗端信号台的活体契约。每个区块只用系统 token 与已登记组件，视觉一旦偏离即为回归。',
    tokens: '色彩角色',
    tokensDesc: '语义 token，而非色值。黄只做行动，青只做功能，品红只做回声。',
    type: '字体角色',
    typeDesc: '三族字体各司其职，数字一律 data-numeric。',
    controls: '基础控件',
    controlsDesc: 'components/ui 的品牌形态：斜切、青描边、黄主按钮。',
    stages: '阶段与状态',
    stagesDesc: '状态通过 data-stage / data-tone 表达，颜色由 CSS 映射。',
    form: '表单',
    formDesc: 'FieldGroup + Field，数字输入使用 data-numeric。',
    empty: '空态',
    emptyTitle: '这里还没有信号',
    emptyBody: '空态也要给出下一步。',
    activity: '账户与最近交易',
    activityDesc: '顶栏在途指示、菜单实时徽章与账户弹窗内嵌台账。',
    compliance: '写前合规确认',
    complianceDesc: '全局链上写操作与签名门控弹窗：未勾选禁用、双勾选启用与版本升级重弹态。',
    complianceUnchecked: '打开（未勾选）',
    complianceReady: '打开（已勾选）',
    complianceUpdated: '打开（版本更新）',
    back: '回到 Explore',
    guide: '规范入口：docs/design-system/README.md',
    progress: '创世进度',
    amountLabel: '数量',
    amountHint: '仅数字，不含单位。',
    typeSpecimen: '灵活的信号台，稳定的价值',
    dataSpecimen: '1,204,500.00',
  },
  en: {
    title: 'Design system',
    intro: 'Living contract of the dark signal deck. Every block uses only system tokens and registered components. Any visual drift here is a regression.',
    tokens: 'Color roles',
    tokensDesc: 'Semantic tokens, never raw values. Yellow acts, cyan functions, magenta echoes.',
    type: 'Type roles',
    typeDesc: 'Three families, three jobs. Numbers always carry data-numeric.',
    controls: 'Base controls',
    controlsDesc: 'Brand form of components/ui: chamfers, cyan outline, yellow primary.',
    stages: 'Stages and status',
    stagesDesc: 'State is expressed through data-stage / data-tone. CSS owns the color mapping.',
    form: 'Forms',
    formDesc: 'FieldGroup + Field. Numeric inputs use data-numeric.',
    empty: 'Empty state',
    emptyTitle: 'No signal here yet',
    emptyBody: 'Even empty states offer a next step.',
    activity: 'Account and recent activity',
    activityDesc: 'Topbar pending indicator, menu live badge, and embedded account ledger.',
    compliance: 'Pre-write compliance gate',
    complianceDesc: 'Global acknowledgement dialog for writes and signatures: disabled, ready, and updated-version notice states.',
    complianceUnchecked: 'Open (unchecked)',
    complianceReady: 'Open (both checked)',
    complianceUpdated: 'Open (updated notice)',
    back: 'Back to Explore',
    guide: 'Spec entry: docs/design-system/README.md',
    progress: 'Genesis progress',
    amountLabel: 'Amount',
    amountHint: 'Digits only, no unit.',
    typeSpecimen: 'Flexible signal deck, stable value',
    dataSpecimen: '1,204,500.00',
  },
} as const

export function DesignSystemShowcase({ locale }: { locale: Locale }) {
  const t = COPY[locale]
  const copy = getCopy(locale)

  return (
    <OutrunShell locale={locale} accountAddress="">
      <div className="page-intro">
        <div>
          <h1>{t.title}</h1>
          <p>{t.intro}</p>
        </div>
      </div>

      <section className="ds-section" aria-labelledby="ds-tokens">
        <SectionHeading id="ds-tokens" title={t.tokens} description={t.tokensDesc} />
        <ul className="ds-swatches">
          {COLOR_ROLES.map((role) => (
            <li key={role.token} className="ds-swatch">
              <span className="ds-swatch__chip" aria-hidden="true">
                <span className="ds-swatch__core" style={{ background: `var(${role.token})` }} />
              </span>
              <span className="ds-swatch__meta">
                <strong>{role[locale]}</strong>
                <code data-numeric>{role.token}</code>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="ds-section" aria-labelledby="ds-type">
        <SectionHeading id="ds-type" title={t.type} description={t.typeDesc} />
        <ul className="ds-type-list">
          {TYPE_ROLES.map((role) => (
            <li key={role.className}>
              <small>{role[locale]}</small>
              <span className={role.className} data-numeric={role.className === 'ds-type-data' ? true : undefined}>
                {role.className === 'ds-type-data' ? t.dataSpecimen : t.typeSpecimen}
              </span>
              <code data-numeric>{role.className}</code>
            </li>
          ))}
        </ul>
      </section>

      <section className="ds-section" aria-labelledby="ds-controls">
        <SectionHeading id="ds-controls" title={t.controls} description={t.controlsDesc} />
        <div className="ds-row">
          <div className="ds-specimen">
            <Button>{copy.common.connect}</Button>
            <code data-numeric>default</code>
          </div>
          <div className="ds-specimen">
            <Button variant="outline">{copy.discovery.clear}</Button>
            <code data-numeric>variant="outline"</code>
          </div>
          <div className="ds-specimen">
            <Button variant="secondary">{copy.common.home}</Button>
            <code data-numeric>variant="secondary"</code>
          </div>
          <div className="ds-specimen">
            <Button variant="ghost">{copy.common.discover}</Button>
            <code data-numeric>variant="ghost"</code>
          </div>
          <div className="ds-specimen">
            <Button variant="destructive">{copy.common.home}</Button>
            <code data-numeric>variant="destructive"</code>
          </div>
          <div className="ds-specimen">
            <Button variant="link">{copy.common.discover}</Button>
            <code data-numeric>variant="link"</code>
          </div>
          <div className="ds-specimen">
            <Button disabled>{copy.common.unavailable}</Button>
            <code data-numeric>disabled</code>
          </div>
        </div>
        <div className="ds-row">
          <div className="ds-specimen">
            <Button size="sm">{copy.common.connect}</Button>
            <code data-numeric>size="sm"</code>
          </div>
          <div className="ds-specimen">
            <Button size="lg">{copy.common.connect}</Button>
            <code data-numeric>size="lg"</code>
          </div>
        </div>
      </section>

      <section className="ds-section" aria-labelledby="ds-stages">
        <SectionHeading id="ds-stages" title={t.stages} description={t.stagesDesc} />
        <div className="ds-row">
          {STAGES.map((stage) => (
            <StageBadge key={stage} stage={stage} locale={locale} />
          ))}
        </div>
        <ul className="ds-row ds-tones">
          {TONES.map((tone) => (
            <li key={tone}>
              <span className="status-dot" data-tone={tone} aria-hidden="true" />
              <code>{tone}</code>
            </li>
          ))}
        </ul>
        <div className="ds-meter">
          <ProgressMeter label={t.progress} value={62.5} amount={625000} threshold={1000000} locale={locale} />
        </div>
      </section>

      <section className="ds-section" aria-labelledby="ds-form">
        <SectionHeading id="ds-form" title={t.form} description={t.formDesc} />
        <div className="ds-form">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="ds-amount">{t.amountLabel}</FieldLabel>
              <Input id="ds-amount" className="numeric-input" inputMode="decimal" placeholder="0.00" data-numeric readOnly />
              <FieldDescription>{t.amountHint}</FieldDescription>
            </Field>
          </FieldGroup>
        </div>
      </section>

      <section className="ds-section" aria-labelledby="ds-empty">
        <SectionHeading id="ds-empty" title={t.empty} />
        <div className="empty-state">
          <h3>{t.emptyTitle}</h3>
          <p>{t.emptyBody}</p>
          <Button nativeButton={false} render={<Link href={localePath(locale, '/memeverse/explore')} />}>
            {t.back}
          </Button>
        </div>
      </section>

      <section className="ds-section" aria-labelledby="ds-activity">
        <SectionHeading id="ds-activity" title={t.activity} description={t.activityDesc} />
        <TxActivitySpecimen locale={locale} />
      </section>

      <section className="ds-section" aria-labelledby="ds-compliance">
        <SectionHeading id="ds-compliance" title={t.compliance} description={t.complianceDesc} />
        <ComplianceAckSpecimen
          locale={locale}
          labels={{
            unchecked: t.complianceUnchecked,
            ready: t.complianceReady,
            updated: t.complianceUpdated,
          }}
        />
      </section>

      <p className="ds-guide">{t.guide}</p>
    </OutrunShell>
  )
}
