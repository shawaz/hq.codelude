import { Suspense } from 'react';
import JoinBoard from '@/components/JoinBoard';

export default function JoinPage() {
  return (
    <Suspense fallback={null}>
      <JoinBoard />
    </Suspense>
  );
}
