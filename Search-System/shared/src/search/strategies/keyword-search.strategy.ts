import {
  SEARCH_FIELD_WEIGHTS,
} from "../../config/search-fields.config.js";

import {
  normalizeQuery,
  tokenizeQuery,
} from "../processing/index.js";

import {
  getSearchableFields,
} from "./search-fields.js";

import type { Product } from "../../types/product.types.js";

import type {
  SearchStrategy,
  StrategyResult,
} from "./search-strategy.types.js";

export class KeywordSearchStrategy
  implements SearchStrategy
{
  search(
    query: string,
    products: Product[]
  ): StrategyResult[] {
    const queryTokens =
      tokenizeQuery(query);

    if (queryTokens.length === 0) {
      return [];
    }

    const results: StrategyResult[] = [];

    for (const product of products) {
      const fields =
        getSearchableFields(product);

      const matchedFields =
        new Set<
          StrategyResult["matchedFields"][number]
        >();

      const matchedTerms =
        new Set<string>();

      let totalScore = 0;

      for (const token of queryTokens) {
        let bestTokenScore = 0;

        for (const field of fields) {
          const matched =
            field.values.some(
              (value) => {
                const normalizedValue =
                  normalizeQuery(value);

                return normalizedValue
                  .split(" ")
                  .includes(token);
              }
            );

          if (!matched) {
            continue;
          }

          matchedFields.add(
            field.field
          );

          matchedTerms.add(
            token
          );

          bestTokenScore = Math.max(
            bestTokenScore,
            SEARCH_FIELD_WEIGHTS[
              field.field
            ]
          );
        }

        totalScore += bestTokenScore;
      }

      const score =
        totalScore /
        queryTokens.length;

      if (score > 0) {
        results.push({
          productId: product.id,

          score,

          matchedFields: [
            ...matchedFields,
          ],

          matchedTerms: [
            ...matchedTerms,
          ],
        });
      }
    }

    return results.sort(
      (a, b) =>
        b.score - a.score
    );
  }
}