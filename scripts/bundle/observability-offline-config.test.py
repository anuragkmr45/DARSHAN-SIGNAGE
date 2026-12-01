#!/usr/bin/env python3
"""Generated production env and Grafana offline/runtime-path regressions."""
import configparser,pathlib,re,subprocess,tempfile,unittest
ROOT=pathlib.Path(__file__).resolve().parents[2];SOURCE=(ROOT/'scripts/bundle/assemble-runtime-bundle.sh').read_text()
class ObservabilityConfiguration(unittest.TestCase):
 def test_actual_production_environment_exposes_file_backed_metrics_token(self):
  start=SOURCE.index('  cat > "$PROD_BACKEND_DIR/.env.production" <<EOF\n')
  body=SOURCE[start:].split('\n',1)[1].split('\nEOF',1)[0]
  output=subprocess.check_output(['bash','-c','cat <<EOF\n'+body+'\nEOF'],env={'PATH':'/usr/bin:/bin'},text=True)
  values=dict(line.split('=',1) for line in output.splitlines() if '=' in line)
  self.assertEqual(values['OBSERVABILITY_METRICS_BEARER_TOKEN_FILE'],'/run/secrets/observability-metrics-bearer-token')
  self.assertNotIn('OBSERVABILITY_METRICS_BEARER_TOKEN',values)
 def test_grafana_disables_downloads_but_does_not_allow_unsigned_plugins(self):
  cfg=configparser.ConfigParser(interpolation=None);cfg.read(ROOT/'deploy/shared/observability/grafana/grafana.ini.template')
  for key in ('reporting_enabled','check_for_updates','check_for_plugin_updates'):self.assertFalse(cfg.getboolean('analytics',key))
  self.assertTrue(cfg.getboolean('plugins','preinstall_disabled'))
  self.assertTrue(cfg.getboolean('plugins','public_key_retrieval_disabled'))
  self.assertFalse(cfg.getboolean('plugins','public_key_retrieval_on_startup'))
  self.assertFalse(cfg.has_option('plugins','allow_loading_unsigned_plugins'))
  self.assertFalse(cfg.getboolean('news','news_feed_enabled'))
 def test_real_production_path_transform_matches_entrypoint_copy(self):
  match=re.search(r"    sed -i 's#/var/lib/grafana/dashboards#.*?\n      \"\$PROD_OBSERVABILITY_DIR/grafana/provisioning/dashboards/dashboards.yml\"",SOURCE,re.S)
  self.assertIsNotNone(match)
  with tempfile.TemporaryDirectory() as folder:
   root=pathlib.Path(folder);(root/'grafana/provisioning/dashboards').mkdir(parents=True)
   (root/'grafana/grafana.ini').write_text((ROOT/'deploy/shared/observability/grafana/grafana.ini.template').read_text())
   provider=root/'grafana/provisioning/dashboards/dashboards.yml';provider.write_text((ROOT/'deploy/shared/observability/grafana/provisioning/dashboards/dashboards.yml').read_text())
   subprocess.run(['bash','-eu','-c',match[0]],env={'PATH':'/usr/bin:/bin','PROD_OBSERVABILITY_DIR':str(root)},check=True)
   expected='/run/darshan-grafana-runtime/config/dashboards'
   self.assertIn(expected+'/vm2-backend.json',(root/'grafana/grafana.ini').read_text());self.assertIn('path: '+expected,provider.read_text())
   self.assertTrue((ROOT/'deploy/shared/observability/grafana/dashboards/vm2-backend.json').is_file())
if __name__=='__main__':unittest.main()
