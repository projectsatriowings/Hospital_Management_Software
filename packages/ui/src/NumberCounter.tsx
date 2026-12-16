import React, { useEffect, useState, useRef } from 'react';

export interface NumberCounterProps {
  value: number;
  durationMs?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

export function NumberCounter({
  value,
  prefix = '',
  suffix = '',
  className,
}: NumberCounterProps) {
  return (
    <span className={className}>
      {prefix}
      {Number(value || 0).toLocaleString('en-IN')}
      {suffix}
    </span>
  );
}
