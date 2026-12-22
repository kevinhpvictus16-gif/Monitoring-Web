import { useEffect, useState, type ImgHTMLAttributes } from 'react';
import { authFetch } from '../lib/api';

/**
 * Fetch a login-protected file with the Authorization header and expose it as a
 * temporary blob: URL (browser <img>/<a> requests cannot attach auth headers).
 */
export function useAuthedBlobUrl(url: string | null | undefined): string | null {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!url) {
      setBlobUrl(null);
      return;
    }
    let active = true;
    let objectUrl: string | null = null;
    setBlobUrl(null);

    authFetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (active) setBlobUrl(null);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  return blobUrl;
}

interface AuthedImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src: string;
}

export function AuthedImage({ src, alt, className, ...rest }: AuthedImageProps) {
  const blobUrl = useAuthedBlobUrl(src);
  if (!blobUrl) {
    return <span className={`block ${className ?? ''}`} role="img" aria-label={alt} />;
  }
  return <img src={blobUrl} alt={alt} className={className} {...rest} />;
}
