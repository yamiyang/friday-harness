import type { ImageAttachment } from '@friday/protocol'

export const IMAGE_PLACEHOLDER = '[图片]'

export function dataUrl({ mime, data }: ImageAttachment) {
  return `data:${mime};base64,${data}`
}

export function placeholder(text: string, images: readonly ImageAttachment[]) {
  return [text, ...images.map(() => IMAGE_PLACEHOLDER)].filter((part) => part).join('\n')
}
