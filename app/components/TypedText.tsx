"use client";

import { useState, useEffect, useMemo } from "react";

interface TypedTextProps {
  strings?: string[];
  text?: string;
  typeSpeed?: number;
  backSpeed?: number;
  backDelay?: number;
  loop?: boolean;
  showCursor?: boolean;
  className?: string;
}

export default function TypedText({
  strings = [],
  text,
  typeSpeed = 30,
  backSpeed = 30,
  backDelay = 1500,
  loop = true,
  showCursor = true,
  className = "",
}: TypedTextProps) {
  const textArray = useMemo(() => (text ? [text] : strings), [text, strings]);
  const [displayedText, setDisplayedText] = useState("");
  const [index, setIndex] = useState(0);
  const [stringIndex, setStringIndex] = useState(0);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showBlinking, setShowBlinking] = useState(true);

  useEffect(() => {
    if (textArray.length === 0 || stringIndex >= textArray.length) {
      return;
    }

    const currentString = textArray[stringIndex] || "";
    const isLastString = stringIndex === textArray.length - 1;
    let timer: ReturnType<typeof setTimeout> | undefined;

    if (!isDeleting && index < currentString.length) {
      // Typing forward
      timer = setTimeout(() => {
        setDisplayedText((prev) => prev + currentString[index]);
        setIndex((prev) => prev + 1);
      }, typeSpeed);
    } else if (!isDeleting && index >= currentString.length) {
      // Finished typing; only delete if another string should follow
      if (textArray.length > 1 && (loop || !isLastString)) {
        timer = setTimeout(() => {
          setIsDeleting(true);
        }, backDelay);
      }
    } else if (isDeleting && displayedText.length > 0) {
      // Typing backward
      timer = setTimeout(() => {
        setDisplayedText((prev) => prev.slice(0, -1));
      }, backSpeed);
    } else if (isDeleting && displayedText.length === 0) {
      // Move to next string
      const nextIndex = loop ? (stringIndex + 1) % textArray.length : stringIndex + 1;
      if (nextIndex < textArray.length) {
        timer = setTimeout(() => {
          setIsDeleting(false);
          setIndex(0);
          setStringIndex(nextIndex);
        }, 0);
      }
    }

    return () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [displayedText, index, isDeleting, stringIndex, typeSpeed, backSpeed, backDelay, textArray, loop]);

  // Blinking cursor effect
  useEffect(() => {
    if (!showCursor) return;
    const cursorTimer = setInterval(() => {
      setShowBlinking((prev) => !prev);
    }, 500);
    return () => clearInterval(cursorTimer);
  }, [showCursor]);

  return (
    <span className={className}>
      {displayedText}
      {showCursor && <span className={showBlinking ? "opacity-100" : "opacity-0"}>|</span>}
    </span>
  );
}
