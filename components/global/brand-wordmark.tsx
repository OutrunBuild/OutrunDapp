import type { ImgHTMLAttributes } from 'react'

const WORDMARK_WEBP = [
  '/brand/BRAND-01-wordmark-transparent-160.webp 160w',
  '/brand/BRAND-01-wordmark-transparent-320.webp 320w',
  '/brand/BRAND-01-wordmark-transparent-480.webp 480w',
].join(', ')

type BrandWordmarkProps = Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  'src' | 'srcSet' | 'width' | 'height'
> & {
  sizes: string
}

export function BrandWordmark({ sizes, ...props }: BrandWordmarkProps) {
  return (
    <picture style={{ display: 'contents' }}>
      <source type="image/webp" srcSet={WORDMARK_WEBP} sizes={sizes} />
      <img
        {...props}
        src="/brand/BRAND-01-wordmark-transparent-480.png"
        width={480}
        height={123}
        decoding="async"
      />
    </picture>
  )
}
