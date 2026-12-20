import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'wccm-corporate'

class RouteTest(unittest.TestCase):
    def test_housing_and_investment_routes(self):
        home = (ROOT/'index.html').read_text()
        for target in ('/florida','/texas','/california-mortgage-locations','https://westcoastcapitalinvestment.com/'):
            self.assertIn('href="' + target + '"', home)
        js = (ROOT/'script.js').read_text()
        states = re.search("var stateNames='([^']+)'",js)[1].split('|')
        self.assertEqual(len(set(states)),50)
        self.assertTrue({'North Dakota','Vermont','South Dakota'}.issubset(states))
        for page in ('buy','apply'):
            form = (ROOT/(page+'.html')).read_text()
            select = re.search('<select id="request-state".*?</select>',form)[0]
            self.assertEqual(re.findall(r'value="([A-Za-z]+)"',select),['Florida','Texas','California'])

    def test_apply_uses_crm_fields(self):
        form = (ROOT/'apply.html').read_text()
        for key in ('full_name','phone','email','property_state','submission_id'):
            self.assertIn('name="'+key+'"',form)

    def test_unsubmitted_forms_stay_local(self):
        js = (ROOT/'script.js').read_text()
        self.assertNotIn('partial-lead',js)
        self.assertNotIn('maybeSendPartial',js)
        self.assertIn('beaconInflightSubmits()',js)
