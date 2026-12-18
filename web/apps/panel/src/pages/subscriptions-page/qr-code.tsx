import { encode } from 'uqr';
import { useMemo } from 'react';

/** A link as a QR code: dark modules on white whatever the theme, which is what scanners read. */
export function QRCode({ label, value }: { label: string; value: string }) {
  const { path, size } = useMemo(() => {
    const { data, size } = encode(value, { ecc: 'M', border: 2 });
    let path = '';
    data.forEach((row, y) => {
      for (let x = 0; x < size; x++) {
        if (!row[x]) continue;
        let end = x;
        while (end + 1 < size && row[end + 1]) end++;
        path += `M${x} ${y}h${end - x + 1}v1h-${end - x + 1}z`;
        x = end;
      }
    });
    return { path, size };
  }, [value]);
  return (
    <svg
      aria-label={label}
      className='block size-37 flex-none rounded-[var(--radius-control)]'
      role='img'
      shapeRendering='crispEdges'
      viewBox={`0 0 ${size} ${size}`}
    >
      <rect fill='#fff' height={size} width={size} />
      <path d={path} fill='#000' />
    </svg>
  );
}
