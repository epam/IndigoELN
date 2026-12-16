import { http, HttpResponse } from 'msw';
import { expect, waitFor, within } from 'storybook/test';

import { ApiImage } from '@/components/common/api-image';

import type { Meta, StoryObj } from '@storybook/react-vite';

// Nothing in the app uses ApiImage right now, so the endpoint is made up; only the handlers serve it.
const PATH = '/api/test/picture';

/** A tiny valid SVG, so the <img> has something real to render. */
const PICTURE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 140 88">' +
  '<rect width="140" height="88" fill="#fff"/>' +
  '<text x="70" y="48" text-anchor="middle" font-size="12" fill="#242424">A + B &#8594; C</text>' +
  '</svg>';

/**
 * Counts requests, so a story can assert one was *not* made. The repo's other "prove it
 * wasn't called" techniques (vi.mock of apiFetch, vi.stubGlobal on fetch) sit below MSW and
 * only work in jsdom; in browser mode the count has to come from the handler itself.
 */
let requests = 0;

const countingHandlers = [
  http.get(PATH, () => {
    requests += 1;
    return HttpResponse.text(PICTURE_SVG, { headers: { 'Content-Type': 'image/svg+xml' } });
  }),
];

function ApiImageHarness({ spacer = false }: { spacer?: boolean }) {
  return (
    <div className="p-4">
      {/* Taller than the viewport plus the 200px root margin, so the image starts unseen. */}
      {spacer && <div style={{ height: '200vh' }} className="bg-neutral-100" />}
      <ApiImage path={PATH} alt="Reaction scheme" className="h-[88px] w-[140px]" />
    </div>
  );
}

const meta = {
  title: 'Common/ApiImage',
  component: ApiImageHarness,
  parameters: { layout: 'fullscreen', msw: { handlers: countingHandlers } },
  // Not in the harness: resetting a module variable while rendering is a render side
  // effect, which the React Compiler lint rules reject.
  beforeEach: () => {
    requests = 0;
  },
  args: {},
} satisfies Meta<typeof ApiImageHarness>;

export default meta;
type Story = StoryObj<typeof meta>;

/** In view on mount, so it loads straight away. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByAltText('Reaction scheme')).toBeInTheDocument();
    await expect(requests).toBe(1);
  },
};

/** The point of the component: nothing is fetched until it is scrolled to. */
export const LoadsOnlyWhenScrolledTo: Story = {
  args: { spacer: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    // Give a request time to happen if it were going to — asserting immediately would pass
    // even against an eager component.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect(canvas.queryByAltText('Reaction scheme')).not.toBeInTheDocument();
    await expect(requests).toBe(0);

    // Re-scrolled on every attempt: a single scroll can land before the frame it needs to
    // reveal is laid out, and scrolling again is a no-op once already at the bottom.
    await waitFor(
      () => {
        canvasElement.ownerDocument.documentElement.scrollTo({ top: 999_999 });
        expect(canvas.getByAltText('Reaction scheme')).toBeInTheDocument();
      },
      { timeout: 10_000 },
    );
    await expect(requests).toBe(1);
  },
};

/** A failed request marks the frame. */
export const FetchFailed: Story = {
  parameters: {
    msw: { handlers: [http.get(PATH, () => new HttpResponse(null, { status: 404 }))] },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    await expect(await canvas.findByLabelText('Reaction scheme could not be loaded')).toBeInTheDocument();
    await expect(canvas.queryByAltText('Reaction scheme')).not.toBeInTheDocument();
  },
};
