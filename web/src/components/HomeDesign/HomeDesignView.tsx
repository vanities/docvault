import { useState } from 'react';
import { Lamp } from 'lucide-react';
import { ResearchPanel } from '../Quant/ResearchPanel';
import { PicksPanel } from './PicksPanel';

// Home design: what designers you trust recommend, built from their videos.
// A thin domain wrapper around ResearchPanel like Tech and Local, with the
// picks drawn from the filed pieces shown above the inbox.
export function HomeDesignView() {
  const [inbox, setInbox] = useState('');
  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto">
      <div className="flex items-center gap-3 mb-1">
        <Lamp className="w-5 h-5 text-orange-400" />
        <h1 className="text-xl font-semibold text-surface-950">Home design</h1>
      </div>
      <p className="text-[12px] text-surface-800 mb-6 leading-relaxed">
        What the designers you follow recommend, pulled from their videos: fixtures, paint,
        hardware, furniture, and the rules they repeat. Scheduled jobs file new videos here; you can
        also paste a link or a transcript below.
      </p>
      <PicksPanel domain="home" refreshKey={inbox} />
      <ResearchPanel
        domain="home"
        title="Home design inbox"
        description="Fetch a YouTube video's captions, paste a transcript or article, or upload a PDF into a home-only research partition."
        pdfHint="Spec sheets, lookbooks, and plan notes. Text is extracted automatically, with no AI parsing."
        onEntriesChange={setInbox}
      />
    </div>
  );
}
