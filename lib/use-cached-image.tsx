"use client";

// 日记簿等页面展示远程图片用：第一次显示时下载并缓存到本地，
// 之后进入应用直接读 IndexedDB 里的本地 blob，不再请求网络。

import { useEffect, useState, type ImgHTMLAttributes } from "react";
import { isRemoteImageUrl, peekCachedImageUrl, resolveCachedImageUrl } from "./remote-image-cache";

function immediateSrc(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!isRemoteImageUrl(value)) return value;
  return peekCachedImageUrl(value);
}

/** 返回可直接放进 <img src> 或 CSS url() 的地址；远程图未就绪时返回 undefined。 */
export function useCachedImageUrl(src?: string | null): string | undefined {
  const value = src?.trim() || undefined;
  const [state, setState] = useState<{ value?: string; src?: string }>(() => ({
    value,
    src: immediateSrc(value),
  }));

  useEffect(() => {
    if (!value) {
      setState({ value, src: undefined });
      return;
    }
    if (!isRemoteImageUrl(value)) {
      setState({ value, src: value });
      return;
    }
    const sync = peekCachedImageUrl(value);
    if (sync) {
      setState({ value, src: sync });
      return;
    }
    let cancelled = false;
    setState({ value, src: undefined });
    void resolveCachedImageUrl(value).then(next => {
      if (!cancelled) setState({ value, src: next });
    });
    return () => {
      cancelled = true;
    };
  }, [value]);

  return state.value === value ? state.src : immediateSrc(value);
}

/** <img> 的缓存版：远程地址自动换成本地副本，其余属性原样透传。 */
export function CachedImage({ src, ...props }: Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & { src?: string | null }) {
  const resolved = useCachedImageUrl(src);
  return <img {...props} src={resolved} />;
}
