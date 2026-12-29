interface RatingStarsProps {
  rating: number;
  /** When provided the stars become clickable; clicking the active star clears it. */
  onRate?: (rating: number) => void;
  size?: "sm" | "lg";
}

/**
 * Five stars. With `onRate` the stars are buttons: clicking star `n` sets n
 * stars, clicking the star that is already the highest clears the rating.
 */
export function RatingStars({ rating, onRate, size = "sm" }: RatingStarsProps) {
  const interactive = Boolean(onRate);

  return (
    <span className={`stars stars--${size}`} aria-label={`星等 ${rating}`} role={interactive ? "group" : undefined}>
      {[1, 2, 3, 4, 5].map((value) => {
        const className = [
          "stars__star",
          value <= rating ? "is-on" : "",
          interactive ? "is-interactive" : "",
        ]
          .filter(Boolean)
          .join(" ");

        if (!onRate) {
          return (
            <span key={value} className={className} aria-hidden="true">
              ★
            </span>
          );
        }

        return (
          <button
            key={value}
            type="button"
            className={className}
            title={value === rating ? `清除星等（${value} 星）` : `${value} 星`}
            aria-label={`${value} 星`}
            aria-pressed={value === rating}
            onClick={() => onRate(value === rating ? 0 : value)}
          >
            ★
          </button>
        );
      })}
    </span>
  );
}
