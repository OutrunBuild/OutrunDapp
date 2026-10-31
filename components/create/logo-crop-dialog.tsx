'use client'

import Cropper, { type Area } from 'react-easy-crop'
import { useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import type { Locale } from '@/lib/data/fixture-repository'

import { ActionDialogShell } from '../global/action-dialogs'
import { getCopy } from '../global/copy'

/** Square output edge: listing sites and wallets render token logos as 200–512px squares, so the
 *  crop pipeline always emits exactly this — oversized inputs are resolved by the crop frame, not
 *  by validation rejections. */
export const LOGO_OUTPUT_EDGE = 512

const ZOOM_MIN = 1
const ZOOM_MAX = 3

export interface LogoCropSource {
  bitmap: ImageBitmap
}

/** Draw the confirmed crop rect (source-image pixels) into the fixed square output and encode it.
 *  WebP keeps alpha and stays small at this size; PNG is the fallback where WebP encode is
 *  unavailable. */
export async function renderCroppedLogo(bitmap: ImageBitmap, rect: Area): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = LOGO_OUTPUT_EDGE
  canvas.height = LOGO_OUTPUT_EDGE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas-unavailable')
  ctx.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height, 0, 0, LOGO_OUTPUT_EDGE, LOGO_OUTPUT_EDGE)
  const webp = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/webp', 0.92),
  )
  if (webp) return webp
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!png) throw new Error('encode-unavailable')
  return png
}

/**
 * Token logo crop station (interactive square crop, the avatar-upload pattern): the pick is shown
 * in a fixed 1:1 frame and the confirm renders the selection to a 512×512 square, so every output
 * is spec-compliant by construction. Pure presentation — the pick's bitmap and object URL are
 * owned and released by the form at its transitions (confirm/cancel/fail/replace/unmount);
 * releasing them in a mount effect here would revoke the URL under StrictMode's mount cycle
 * before the image ever loads.
 */
export function LogoCropDialog({
  locale,
  source,
  imageUrl,
  onConfirm,
  onDiscard,
  onError,
}: {
  locale: Locale
  source: LogoCropSource
  imageUrl: string
  onConfirm: (blob: Blob) => void
  onDiscard: () => void
  onError: () => void
}) {
  const copy = getCopy(locale).create
  const [crop, setCrop] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(ZOOM_MIN)
  const rectRef = useRef<Area | null>(null)
  const [rectReady, setRectReady] = useState(false)
  const zoomPct = ((zoom - ZOOM_MIN) / (ZOOM_MAX - ZOOM_MIN)) * 100

  function confirm() {
    const rect = rectRef.current
    if (!rect) return
    void renderCroppedLogo(source.bitmap, rect)
      .then(onConfirm)
      .catch(onError)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onDiscard()
      }}
    >
      <ActionDialogShell
        title={copy.cropTitle}
        closeLabel={getCopy(locale).common.close}
        contentClass="logo-crop-pop"
      >
        <div className="logo-crop__stage" role="group" aria-label={copy.cropStageLabel}>
          <Cropper
            image={imageUrl}
            crop={crop}
            zoom={zoom}
            aspect={1}
            showGrid={false}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={(_area, areaPixels) => {
              rectRef.current = areaPixels
              setRectReady(true)
            }}
          />
        </div>
        {/* Continuous zoom slider (Twitter-crop lineage): a 2px monochrome hairline — white fill
            left of the thumb, quiet gray rest — and a small white circular thumb. Deliberately
            colorless: the gesture is transient, cyan stays reserved for keyboard focus. */}
        <input
          className="logo-crop__range"
          type="range"
          min={ZOOM_MIN}
          max={ZOOM_MAX}
          step={0.01}
          value={zoom}
          aria-label={copy.cropZoomLabel}
          onChange={(event) => setZoom(Number(event.target.value))}
          style={{
            background: `linear-gradient(to right, var(--color-text) ${zoomPct}%, var(--color-border) ${zoomPct}%) center / 100% 2px no-repeat`,
          }}
        />
        <footer className="logo-crop__actions">
          {/* Single full-width ghost CTA (yellow chamfer outline, hover fills): discard happens
              through the head ✕ / Esc, no separate cancel button (2026-10-31 user ruling) */}
          <Button
            type="button"
            className="ax-ghost-cta"
            disabled={!rectReady}
            onClick={confirm}
          >
            {copy.cropConfirm}
          </Button>
        </footer>
      </ActionDialogShell>
    </Dialog>
  )
}
