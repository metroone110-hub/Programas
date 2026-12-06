import React from 'react';
import { motion } from 'framer-motion';
import { easeIOS } from '../motion/kit';

interface Props {
  text: string;
  className?: string;
  as?: 'h1' | 'h2';
  delay?: number;
}

export const AnimatedTitle: React.FC<Props> = React.memo(({
  text,
  className = 'ios-large-title',
  as = 'h1',
  delay = 0,
}) => {
  const MotionHeading = as === 'h2' ? motion.h2 : motion.h1;

  return (
    <MotionHeading
      key={text}
      className={className}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: easeIOS, delay }}
    >
      {text}
    </MotionHeading>
  );
});
AnimatedTitle.displayName = 'AnimatedTitle';
