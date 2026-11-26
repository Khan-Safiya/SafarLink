import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import KPIMetricsGrid from "../KPIMetricsGrid";

const props = { duration: "45 mins", distance: "12 km", price: 120, calories: 80, co2: 300 };

/** The <dd> that follows the "Safety score" <dt>. */
const safetyValue = () => screen.getByText("Safety score").nextElementSibling;

describe("KPIMetricsGrid", () => {
    it("shows a dash when there is no safety score", () => {
        render(<KPIMetricsGrid {...props} safetyScore={null} />);
        expect(safetyValue()).toHaveTextContent(/^—$/);
        expect(screen.queryByText(/\/100/)).not.toBeInTheDocument();
    });

    it("shows the score out of 100", () => {
        render(<KPIMetricsGrid {...props} safetyScore={85} />);
        expect(safetyValue()).toHaveTextContent(/^85\/100$/);
    });
});
