import tempfile
from pathlib import Path
import unittest
from unittest.mock import Mock

import pypdfium2 as pdfium
from PIL import Image
from reportlab.pdfgen.canvas import Canvas

from agent import Agent, Journal
from cups import capability_map, connection_state, ppd_choices, usb_present
from render import render


class PrintAgentTest(unittest.TestCase):
    def test_capabilities_leave_unavailable_modes_out(self):
        ppd = ppd_choices("PageSize/Media: *A4 Letter\nColorModel/Colour: *Gray RGB\n"
                          "Duplex/Sides: *None ManualDuplex")
        mapped = capability_map(ppd,{"sides-supported":"one-sided"})
        self.assertEqual(set(mapped["ink"]),{"mono","colour"})
        self.assertEqual(set(mapped["paper"]),{"A4"})
        self.assertEqual(set(mapped["sides"]),{"single"})

    def test_paper_jam_is_distinct_from_busy_and_offline(self):
        wire = {"printer-is-accepting-jobs":True,"printer-state":4}
        self.assertEqual(connection_state({**wire,"printer-state-reasons":["media-jam","com.epson.error"]}),"paper_jam")
        self.assertEqual(connection_state({**wire,"printer-state-reasons":["offline-report"]}),"unavailable")
        self.assertEqual(connection_state({**wire,"printer-state-reasons":["com.epson.COM_001-error"]}),"communication_error")
        self.assertEqual(connection_state({**wire,"printer-state-reasons":["cups-waiting-for-job-completed"]}),"busy")
        self.assertEqual(connection_state({**wire,"printer-state":3,"printer-state-reasons":["media-empty"]}),"out_of_paper")

    def test_usb_reconnect_matches_the_registered_device_serial(self):
        uri = "usb://EPSON/L3210%20Series?serial=DEVICE-A"
        same_model = '"USB Product Name" = "L3210 Series"\n"USB Serial Number" = "DEVICE-AB"'
        expected = '"USB Product Name" = "L3210 Series"\n"USB Serial Number" = "DEVICE-A"'
        self.assertFalse(usb_present(uri,same_model,"L3210 Series"))
        self.assertTrue(usb_present(uri,expected,"L3210 Series"))
        self.assertTrue(usb_present(uri,expected))

    def test_renderer_applies_ranges_copies_and_split_duplex_documents(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            source_path = folder/"source.pdf"
            picture_path = folder/"photo.png"
            output = folder/"output.pdf"
            canvas = Canvas(str(source_path),pagesize=(400,600))
            for page in range(3):
                canvas.drawString(31,46,f"Test page {page+1}")
                canvas.showPage()
            canvas.save()
            Image.new("RGBA",(20,40),(80,42,170,120)).save(picture_path)
            render({"files":[{"path":str(source_path),"pages":[2],"mime":"application/pdf"},
                             {"path":str(picture_path),"pages":[1],"mime":"image/png"}],
                    "options":{"paper":"A4","service":"document","ink":"mono","sides":"double","copies":2},
                    "output":str(output)})
            with pdfium.PdfDocument(output) as result:
                self.assertEqual(len(result),8)
                for index in range(8):
                    page = result[index]
                    self.assertEqual(round(page.get_width()),595)
                    self.assertEqual(len(list(page.get_objects())),int(index%2==0))
                    page.close()

    def test_recovery_finds_existing_spool_without_submitting_again(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            journal = Journal(folder/"jobs.sqlite3")
            backend, cups = Mock(), Mock()
            backend.post.return_value = {"ok":True}
            cups.find.return_value = 17
            cups.state.return_value = ("complete","job-completed-successfully")
            job = {"id":"order-job","lease":"lease","queue":"Epson"}
            journal.keep(job,"QuickPrint-order-job")
            agent = Agent(backend,cups,journal,folder,[])
            agent.reconcile()
            agent.reconcile()
            agent.reconcile()
            self.assertEqual(journal.open_jobs(),[])
            cups.submit.assert_not_called()
            events = [call.args[1]["event"] for call in backend.post.call_args_list]
            self.assertEqual(events,["spooled","spooled","complete"])
            journal.connection.close()

    def test_unknown_dispatch_remains_closed_for_manual_reconciliation(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            journal = Journal(folder/"jobs.sqlite3")
            backend, cups = Mock(), Mock()
            cups.find.return_value = None
            journal.keep({"id":"job","lease":"lease","queue":"Epson"},"QuickPrint-job")
            Agent(backend,cups,journal,folder,[]).reconcile()
            self.assertEqual(backend.post.call_args.args[1]["event"],"fail")
            self.assertEqual(journal.open_jobs(),[])
            cups.submit.assert_not_called()
            journal.connection.close()


if __name__=="__main__":
    unittest.main()
